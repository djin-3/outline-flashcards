import { describe, expect, it } from "vitest";
import { JA } from "../src/i18n";
import { type Card, parseCards } from "../src/parser";
import { captureCheckpoint, commitGrade, deckLabel, deckTitle, keyAction, keysOf, noteCaption, refreshQueue, relocate, revertGrade, sessionProgress, type ReviewSession } from "../src/session";
import { stateOf, type States, withReview } from "../src/records";
import { fromSm2, review, sessionCards } from "../src/schedule";
import { logEntry, logLine, withoutLastLine } from "../src/review-log";

const NOTE = "n.md";
const S = fromSm2({ due: 0, interval: 1, ease: 2.5, reps: 1, lapses: 0 });
const parse = (src: string, path = NOTE) => parseCards(path, src);
const q = (cards: readonly Card[]) => cards.map((c) => c.question);

describe("relocate", () => {
	it("follows a block id through an edited question and answer", () => {
		const [card] = parse("- 首都は ;; 東京 ^tky001");
		const after = parse("メモ\n- 日本の首都は？ ;; 東京都 ^tky001");
		expect(relocate(card!, after)).toMatchObject({ question: "日本の首都は？", answer: "東京都", line: 1 });
	});

	it("finds a card without id by question after lines moved", () => {
		const [, card] = parse("- 親 ;;\n  - Q ;; A");
		const after = parse("- 足した ;; x\n- 親 ;;\n  - 足した2 ;; y\n  - Q ;; 直した答え");
		expect(relocate(card!, after)).toMatchObject({ answer: "直した答え", line: 3 });
	});

	it("breaks ties by same indent, then nearest line", () => {
		const [card] = parse("x\nx\nx\n  - Q ;; A");
		const candidates = [...parse("- Q ;; top"), ...parse("x\nx\nx\nx\nx\nx\nx\nx\n  - Q ;; deep far"), ...parse("x\nx\n  - Q ;; deep near")];
		expect(relocate(card!, candidates)?.answer).toBe("deep near");
	});

	it("returns null when the marker was removed or the question changed without an id", () => {
		const [card] = parse("- Q ;; A");
		expect(relocate(card!, parse("- Q A"))).toBeNull();
		expect(relocate(card!, parse("- Q2 ;; A"))).toBeNull();
		const [withId] = parse("- Q ;; A ^gone01");
		expect(relocate(withId!, parse("- Q ;; A"))).toBeNull();
	});

	it("follows a card that had no id after a block id is appended", () => {
		const [card] = parse("- Q ;; A");
		expect(relocate(card!, parse("- Q ;; A ^abc001"))).toMatchObject({ question: "Q", answer: "A", blockId: "abc001" });
	});

	it("still prefers a same-question card that has no id over one that already has one", () => {
		const [, card] = parse("- Q ;; first ^aaa001\n- Q ;; second");
		expect(relocate(card!, parse("- Q ;; first ^aaa001\n- Q ;; second"))?.answer).toBe("second");
	});

	it("re-renders a subtree answer after a child was added", () => {
		const [card] = parse("- 三原色 ;; ^rgb001\n  - 赤\n  - 緑");
		const after = parse("- 三原色 ;; ^rgb001\n  - 赤\n  - 緑\n  - 青");
		expect(relocate(card!, after)?.answer).toBe("- 赤\n- 緑\n- 青");
	});
});

describe("refreshQueue", () => {
	const before = parse("- 親 ;; ^par001\n  - 子");
	const other = parse("- 他 ;; x", "other.md");
	const queue = [...before, ...other];
	const seen = new Set(queue.flatMap(keysOf));
	const states: States = {};

	it("updates the card on screen and appends cards made while editing", () => {
		const edited = parse("- 親（直した） ;; ^par001\n  - 子 ;; 新しいカード\n  - 子2 ;;\n    - 孫");
		const r = refreshQueue({ queue, path: NOTE, noteCards: edited, seen, states, newRemaining: 20 });
		expect(r.currentGone).toBe(false);
		expect(q(r.queue)).toEqual(["親（直した）", "他", "子", "子2"]);
		expect(q(r.added)).toEqual(["子", "子2"]);
	});

	it("respects the new-card limit, counting new cards already waiting", () => {
		const edited = parse("- 親 ;; ^par001\n  - a ;; 1\n  - b ;; 2\n  - c ;; 3");
		// 親 and 他 are new and still waiting: 3 - 2 = 1 slot.
		expect(q(refreshQueue({ queue, path: NOTE, noteCards: edited, seen, states, newRemaining: 3 }).added)).toEqual(["a"]);
		// Once both have records, every slot left today is free.
		const rated: States = { [before[0]!.key]: S, [other[0]!.key]: S };
		expect(q(refreshQueue({ queue, path: NOTE, noteCards: edited, seen, states: rated, newRemaining: 2 }).added)).toEqual(["a", "b"]);
	});

	it("does not add cards that already have records or were seen", () => {
		const edited = parse("- 親 ;; ^par001\n  - old ;; o ^old001\n  - 他 ;; x");
		const r = refreshQueue({ queue, path: NOTE, noteCards: edited, seen, states: { [edited[1]!.key]: S }, newRemaining: 20 });
		expect(q(r.added)).toEqual(["他"]); // n.md の「他」は other.md の「他」とは別カード
		const again = refreshQueue({ queue: r.queue, path: NOTE, noteCards: edited, seen: new Set([...seen, ...r.added.flatMap(keysOf)]), states: {}, newRemaining: 20 });
		expect(again.added.map((c) => c.blockId)).toEqual(["old001"]);
	});

	it("marks the card on screen as gone and drops other removed cards", () => {
		const r = refreshQueue({ queue, path: NOTE, noteCards: parse("- 親\n  - 子"), seen, states, newRemaining: 20 });
		expect(r.currentGone).toBe(true);
		expect(q(r.queue)).toEqual(["親", "他"]);
		const later = refreshQueue({ queue: [other[0]!, ...before], path: NOTE, noteCards: [], seen, states, newRemaining: 20 });
		expect(later.currentGone).toBe(false);
		expect(q(later.queue)).toEqual(["他"]);
	});

	it("follows a renamed note", () => {
		const moved = parse("- 親 ;; ^par001\n  - 子", "dir/n.md");
		const r = refreshQueue({ queue, path: "dir/n.md", oldPath: NOTE, noteCards: moved, seen, states, newRemaining: 20 });
		expect(r.queue[0]?.path).toBe("dir/n.md");
		expect(r.currentGone).toBe(false);
	});

	it("does not mark the current card gone when a block id is appended during a first rating", () => {
		const cards = parse("- A ;; a\n- B ;; b");
		const after = parse("- A ;; a ^aaa001\n- B ;; b");
		const r = refreshQueue({
			queue: cards,
			path: NOTE,
			noteCards: after,
			seen: new Set(cards.flatMap(keysOf)),
			states: {},
			newRemaining: 20,
		});
		expect(r.currentGone).toBe(false);
		expect(r.queue[0]).toMatchObject({ question: "A", blockId: "aaa001" });
		expect(q(r.queue)).toEqual(["A", "B"]);
	});
});

describe("keyAction", () => {
	const plain = (key: string) => ({ key, modified: false, inEditable: false });

	it("reveals with Space/Enter and grades with 1-4 only on the answer", () => {
		expect(keyAction(plain(" "), "question")).toEqual({ kind: "reveal" });
		expect(keyAction(plain("1"), "question")).toBeNull();
		expect(keyAction(plain("1"), "answer")).toEqual({ kind: "grade", grade: "again" });
		expect(keyAction(plain("4"), "answer")).toEqual({ kind: "grade", grade: "easy" });
		expect(keyAction(plain("5"), "answer")).toBeNull();
		expect(keyAction(plain("0"), "answer")).toBeNull();
		expect(keyAction(plain("Enter"), "gone")).toEqual({ kind: "next" });
		expect(keyAction(plain("1"), "gone")).toBeNull();
		expect(keyAction(plain(" "), "done")).toBeNull();
	});

	it("ignores keys with modifiers or typed into an editable element", () => {
		expect(keyAction({ key: "2", modified: false, inEditable: true }, "answer")).toBeNull();
		expect(keyAction({ key: "2", modified: true, inEditable: false }, "answer")).toBeNull();
		expect(keyAction({ key: " ", modified: false, inEditable: true }, "question")).toBeNull();
	});

	it("undoes with Backspace or z in any phase, including Ctrl/Cmd+Z", () => {
		expect(keyAction(plain("Backspace"), "question")).toEqual({ kind: "undo" });
		expect(keyAction(plain("Backspace"), "answer")).toEqual({ kind: "undo" });
		expect(keyAction(plain("Backspace"), "gone")).toEqual({ kind: "undo" });
		expect(keyAction(plain("Backspace"), "done")).toEqual({ kind: "undo" });
		expect(keyAction(plain("z"), "question")).toEqual({ kind: "undo" });
		expect(keyAction(plain("Z"), "answer")).toEqual({ kind: "undo" });
		expect(keyAction({ key: "z", modified: true, inEditable: false }, "done")).toEqual({ kind: "undo" });
		expect(keyAction({ key: "Backspace", modified: true, inEditable: false }, "answer")).toBeNull();
		expect(keyAction({ key: "z", modified: false, inEditable: true }, "answer")).toBeNull();
	});
});

describe("deckTitle", () => {
	it("uses the note basename for a single-note review", () => {
		expect(deckTitle({ kind: "note", basename: "Sample note B" }, JA)).toBe("Sample note B");
	});

	it("uses 全ノート when reviewing all notes with no tag filter", () => {
		expect(deckTitle({ kind: "all", tags: [] }, JA)).toBe("全ノート");
	});

	it("joins the tag filter for an all-notes review", () => {
		expect(deckTitle({ kind: "all", tags: ["資料", "言語"] }, JA)).toBe("資料、言語");
	});
});

describe("noteCaption", () => {
	it("shows only the file name, without folders or .md", () => {
		expect(noteCaption("notes/language/Sample note A.md")).toBe("Sample note A");
		expect(noteCaption("inbox/note")).toBe("note");
	});
});

describe("sessionProgress", () => {
	it("counts the card on screen as n, and remaining plus already-rated as N", () => {
		expect(sessionProgress({ reviewed: 0, remaining: 20 })).toEqual({ current: 1, total: 20 });
		expect(sessionProgress({ reviewed: 2, remaining: 18 })).toEqual({ current: 3, total: 20 });
	});

	it("grows N when a learning card is requeued or a new card is added", () => {
		expect(sessionProgress({ reviewed: 2, remaining: 19 })).toEqual({ current: 3, total: 21 });
	});

	it("shows reviewed/reviewed when the queue is empty", () => {
		expect(sessionProgress({ reviewed: 20, remaining: 0 })).toEqual({ current: 20, total: 20 });
		expect(sessionProgress({ reviewed: 0, remaining: 0 })).toEqual({ current: 0, total: 0 });
	});
});

describe("deckLabel", () => {
	const all = (tags: string[]) => ({ kind: "all" as const, tags });
	const note = { kind: "note" as const, basename: "n" };

	it("shows each tag's last segment, deduplicated, joined with a comma", () => {
		expect(deckLabel({ noteTags: ["#資料/語学", "#音声", "#語学"], scope: note, basename: "n" })).toBe("語学, 音声");
	});

	it("keeps only tags matching review-all targets, nested ones included", () => {
		const tags = ["#資料/語学", "#資料/語学/音声", "#todo", "#資料x"];
		expect(deckLabel({ noteTags: tags, scope: all(["資料/語学"]), basename: "n" })).toBe("語学, 音声");
		expect(deckLabel({ noteTags: ["#Lang/EN"], scope: all(["lang"]), basename: "n" })).toBe("EN");
	});

	it("uses every tag when review-all has no targets", () => {
		expect(deckLabel({ noteTags: ["#a/b", "#c"], scope: all([]), basename: "n" })).toBe("b, c");
	});

	it("falls back to the note name when no tag is left", () => {
		expect(deckLabel({ noteTags: [], scope: note, basename: "Sample note A" })).toBe("Sample note A");
		expect(deckLabel({ noteTags: ["#todo"], scope: all(["資料"]), basename: "メモ" })).toBe("メモ");
	});
});

const NOW = new Date("2026-11-21T12:00:00+09:00").getTime();

function sessionOf(cards: Card[]): ReviewSession {
	return {
		queue: [...cards],
		seen: new Set(cards.flatMap(keysOf)),
		reviewed: 0,
		scope: { kind: "all", tags: [] },
		undo: [],
	};
}

function dataOf(states: States = {}, count = 0) {
	return { states: { ...states }, newToday: { day: "2026-11-21", count } };
}

/** Same path as a successful rating in the modal: snapshot, write records, commit the session. */
function gradeNow(session: ReviewSession, data: ReturnType<typeof dataOf>, grade: "again" | "hard" | "good" | "easy") {
	const card = session.queue[0];
	if (!card) throw new Error("empty queue");
	const before = captureCheckpoint(session, data, "");
	const prev = stateOf(card, data.states);
	if (prev === undefined) data.newToday = { day: data.newToday.day, count: data.newToday.count + 1 };
	data.states = withReview(data.states, card, card.blockId, review(prev, grade, NOW));
	const line = logLine(logEntry({ key: card.key, at: NOW, grade, before: prev?.state ?? 0 }));
	commitGrade(session, { ...before, logLine: line }, card, data.states);
	return line;
}

describe("revertGrade", () => {
	it("restores FSRS records, newToday, progress, and the log line after a rating", () => {
		const cards = parse("- 既出 ;; a ^aaa001\n- 新規 ;; b ^bbb001");
		const prior = review(undefined, "good", NOW - 86_400_000);
		const data = dataOf({ [cards[0]!.key]: prior }, 5);
		const session = sessionOf(cards);
		const statesBefore = structuredClone(data.states);
		const newTodayBefore = { ...data.newToday };
		const queueBefore = q(session.queue);
		const log1 = gradeNow(session, data, "easy");
		expect(data.states[cards[0]!.key]).not.toEqual(prior);
		expect(session.reviewed).toBe(1);
		expect(q(session.queue)).toEqual(["新規"]);
		expect(sessionProgress({ reviewed: session.reviewed, remaining: session.queue.length })).toEqual({ current: 2, total: 2 });
		const log2 = gradeNow(session, data, "good");
		expect(data.newToday.count).toBe(6);
		expect(session.reviewed).toBe(2);
		expect(stateOf(cards[1]!, data.states)).toBeDefined();
		expect(withoutLastLine(log1 + log2, log2)).toBe(log1);

		const second = revertGrade(session, data);
		expect(second?.logLine).toBe(log2);
		expect(data.newToday).toEqual({ day: "2026-11-21", count: 5 });
		expect(stateOf(cards[1]!, data.states)).toBeUndefined();
		expect(q(session.queue)).toEqual(["新規"]);
		expect(session.reviewed).toBe(1);
		expect(sessionProgress({ reviewed: session.reviewed, remaining: session.queue.length })).toEqual({ current: 2, total: 2 });
		expect(withoutLastLine(log1 + log2, second!.logLine)).toBe(log1);

		const first = revertGrade(session, data);
		expect(first?.logLine).toBe(log1);
		expect(data.states).toEqual(statesBefore);
		expect(data.newToday).toEqual(newTodayBefore);
		expect(q(session.queue)).toEqual(queueBefore);
		expect(session.reviewed).toBe(0);
		expect(session.undo).toHaveLength(0);
		expect(revertGrade(session, data)).toBeNull();
		expect(data.states).toEqual(statesBefore);
	});

	it("advances to the next card after an id is written mid-rating, and undo still works", () => {
		const cards = parse("- A ;; a\n- B ;; b");
		const session = sessionOf(cards);
		const data = dataOf();
		const before = captureCheckpoint(session, data, "");
		const after = parse("- A ;; a ^aaa001\n- B ;; b");
		const r = refreshQueue({
			queue: session.queue,
			path: NOTE,
			noteCards: after,
			seen: session.seen,
			states: data.states,
			newRemaining: 20,
		});
		expect(r.currentGone).toBe(false);
		session.queue = r.queue;
		const saved = session.queue[0]!;
		expect(saved.blockId).toBe("aaa001");
		const prev = stateOf(saved, data.states);
		if (prev === undefined) data.newToday = { day: data.newToday.day, count: data.newToday.count + 1 };
		data.states = withReview(data.states, saved, saved.blockId, review(prev, "easy", NOW));
		const line = logLine(logEntry({ key: saved.key, at: NOW, grade: "easy", before: prev?.state ?? 0 }));
		commitGrade(session, { ...before, queue: session.queue.slice(), logLine: line }, saved, data.states);
		expect(session.queue[0]?.question).toBe("B");
		expect(session.reviewed).toBe(1);

		revertGrade(session, data);
		expect(session.queue[0]).toMatchObject({ question: "A", blockId: "aaa001" });
		expect(session.queue.map((c) => c.question)).toEqual(["A", "B"]);
		expect(session.reviewed).toBe(0);
		expect(stateOf(saved, data.states)).toBeUndefined();
	});

	it("still appends もう一回 to the end after a shuffled start", () => {
		const cards = parse("- A ;; a ^aaa001\n- B ;; b ^bbb001\n- C ;; c ^ccc001");
		const start = sessionCards({ due: cards, fresh: [] }, { randomOrder: true, random: () => 0 });
		expect(q(start)).toEqual(["B", "C", "A"]);
		const data = dataOf();
		const session = sessionOf(start);
		gradeNow(session, data, "again");
		expect(q(session.queue)).toEqual(["C", "A", "B"]);
	});

	it("removes a もう一回 card from the end of the queue and restores n/N", () => {
		const cards = parse("- A ;; a ^aaa001\n- B ;; b ^bbb001\n- C ;; c ^ccc001");
		const data = dataOf();
		const session = sessionOf(cards);
		gradeNow(session, data, "again");
		expect(q(session.queue)).toEqual(["B", "C", "A"]);
		expect(session.reviewed).toBe(1);
		expect(sessionProgress({ reviewed: session.reviewed, remaining: session.queue.length })).toEqual({ current: 2, total: 4 });
		expect(stateOf(cards[0]!, data.states)).toBeDefined();

		revertGrade(session, data);
		expect(q(session.queue)).toEqual(["A", "B", "C"]);
		expect(session.reviewed).toBe(0);
		expect(sessionProgress({ reviewed: session.reviewed, remaining: session.queue.length })).toEqual({ current: 1, total: 3 });
		expect(data.states).toEqual({});
		expect(data.newToday.count).toBe(0);
	});
});

describe("withoutLastLine", () => {
	it("drops the last line only when it matches, even without a trailing newline", () => {
		const a = '{"k":"aaa001"}\n';
		const b = '{"k":"bbb001"}\n';
		expect(withoutLastLine(a + b, b)).toBe(a);
		expect(withoutLastLine(a + b, a)).toBeNull();
		expect(withoutLastLine((a + b).trimEnd(), b.trimEnd())).toBe(a);
		expect(withoutLastLine("", b)).toBeNull();
	});
});
