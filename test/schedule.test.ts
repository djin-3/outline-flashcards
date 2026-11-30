import { describe, expect, it } from "vitest";
import { JA } from "../src/i18n";
import { parseData, syntaxOf } from "../src/data";
import { parseCards } from "../src/parser";
import { logEntry, logLine } from "../src/review-log";
import { type ReviewState, GRADES, buildQueue, fromSm2, isShortTerm, previewLabel, review, sessionCards, shuffle } from "../src/schedule";

const NOW = new Date(2026, 10, 19, 12, 0).getTime();
const MIN = 60_000;
const DAY = 86_400_000;
const midnight = (t: number) => new Date(t).getHours() === 0 && new Date(t).getMinutes() === 0;

describe("review (FSRS, default parameters)", () => {
	it("keeps a new card in learning steps on Again/Hard/Good and graduates on Easy", () => {
		const [again, hard, good, easy] = GRADES.map((g) => review(undefined, g, NOW));
		expect(again!.due - NOW).toBe(1 * MIN);
		expect(hard!.due - NOW).toBe(6 * MIN);
		expect(good!.due - NOW).toBe(10 * MIN);
		expect([again, hard, good].every((s) => isShortTerm(s!))).toBe(true);
		expect(isShortTerm(easy!)).toBe(false);
		expect(easy!.scheduled_days).toBeGreaterThanOrEqual(1);
		expect(midnight(easy!.due)).toBe(true);
	});

	it("graduates after Good, Good and then grows intervals on later Goods", () => {
		let s = review(undefined, "good", NOW);
		s = review(s, "good", NOW + 10 * MIN);
		expect(isShortTerm(s)).toBe(false);
		const days: number[] = [s.scheduled_days];
		let t = s.due;
		for (let i = 0; i < 4; i++) {
			s = review(s, "good", t);
			days.push(s.scheduled_days);
			t = s.due;
		}
		for (let i = 1; i < days.length; i++) expect(days[i]!).toBeGreaterThan(days[i - 1]!);
		expect(s.reps).toBe(6);
	});

	it("orders next due Again < Hard < Good < Easy for a review card", () => {
		const base = fromSm2({ due: NOW, interval: 10, ease: 2.5, reps: 3, lapses: 0 });
		const dues = GRADES.map((g) => review(base, g, NOW).due);
		for (let i = 1; i < dues.length; i++) expect(dues[i]!).toBeGreaterThan(dues[i - 1]!);
	});

	it("sends a review card to relearning on Again, counts a lapse, and stays in the session", () => {
		const base = fromSm2({ due: NOW, interval: 10, ease: 2.5, reps: 3, lapses: 0 });
		const lapsed = review(base, "again", NOW);
		expect(isShortTerm(lapsed)).toBe(true);
		expect(lapsed.lapses).toBe(1);
		expect(lapsed.due - NOW).toBe(10 * MIN);
		expect(lapsed.stability).toBeLessThan(base.stability);
	});

	it("keeps every Again in the session, whatever state the card was in", () => {
		const learning = review(undefined, "good", NOW);
		const reviewCard = fromSm2({ due: NOW, interval: 30, ease: 2.5, reps: 5, lapses: 0 });
		const relearning = review(reviewCard, "again", NOW);
		for (const prev of [undefined, learning, reviewCard, relearning]) {
			const next = review(prev, "again", NOW);
			expect(isShortTerm(next)).toBe(true);
			expect(next.due - NOW).toBeLessThanOrEqual(10 * MIN);
		}
	});

	it("does not throw when the last review is in the future (clock skew between devices)", () => {
		const s = fromSm2({ due: NOW + 3 * DAY, interval: 1, ease: 2.5, reps: 1, lapses: 0 });
		expect(s.last_review!).toBeGreaterThan(NOW);
		expect(review(s, "good", NOW).due).toBeGreaterThan(NOW);
		expect(GRADES.map((g) => previewLabel(s, g, NOW, JA))).toHaveLength(4);
	});

	it("labels buttons in minutes for steps and days after", () => {
		expect(GRADES.map((g) => previewLabel(undefined, g, NOW, JA)).slice(0, 3)).toEqual(["1分", "6分", "10分"]);
		const base = fromSm2({ due: NOW, interval: 10, ease: 2.5, reps: 3, lapses: 0 });
		expect(previewLabel(base, "good", NOW, JA)).toMatch(/^\d+日$/);
	});
});

describe("fromSm2", () => {
	it("maps a review card: due kept, stability = interval, difficulty from ease", () => {
		const s = fromSm2({ due: NOW, interval: 8, ease: 2.5, reps: 3, lapses: 1 });
		expect(s).toEqual({ due: NOW, stability: 8, difficulty: 5, scheduled_days: 8, learning_steps: 0, reps: 3, lapses: 1, state: 2, last_review: NOW - 8 * DAY });
	});

	it("maps ease linearly to difficulty and clamps", () => {
		const d = (ease: number) => fromSm2({ due: NOW, interval: 1, ease, reps: 1, lapses: 0 }).difficulty;
		expect(d(1.3)).toBeCloseTo(10);
		expect(d(1.9)).toBeCloseTo(7.5);
		expect(d(3.7)).toBe(1);
		expect(d(5)).toBe(1);
	});

	it("maps an Again-rated card to learning, or relearning after lapses", () => {
		const fresh = fromSm2({ due: NOW, interval: 0, ease: 2.3, reps: 0, lapses: 0 });
		expect(fresh).toMatchObject({ state: 1, scheduled_days: 0, last_review: NOW - 10 * MIN });
		expect(fresh.stability).toBeCloseTo(0.212);
		expect(fromSm2({ due: NOW, interval: 0, ease: 2.3, reps: 0, lapses: 2 }).state).toBe(3);
	});

	it("gives states FSRS can schedule from", () => {
		const s = fromSm2({ due: NOW, interval: 4, ease: 2.65, reps: 1, lapses: 0 });
		const next = review(s, "good", NOW);
		expect(next.scheduled_days).toBeGreaterThan(4);
		expect(Number.isFinite(next.stability) && Number.isFinite(next.difficulty)).toBe(true);
	});
});

describe("buildQueue", () => {
	const cards = parseCards("n.md", ["- a ;; 1", "- b ;; 2", "- c ;; 3", "- d ;; 4"].join("\n"));
	const [a, b, c] = cards;
	const at = (due: number): ReviewState => ({ ...fromSm2({ due, interval: 1, ease: 2.5, reps: 1, lapses: 0 }) });

	it("returns due cards oldest first and caps new cards", () => {
		const states = { [a!.key]: at(NOW - 1000), [b!.key]: at(NOW - 5000), [c!.key]: at(NOW + DAY) };
		const q = buildQueue(cards, states, NOW, 0);
		expect(q.due.map((x) => x.question)).toEqual(["b", "a"]);
		expect(q.fresh).toEqual([]);
		expect(buildQueue(cards, {}, NOW, 2).fresh.map((x) => x.question)).toEqual(["a", "b"]);
	});
});

describe("shuffle", () => {
	const seq = (values: number[]) => {
		let i = 0;
		return () => {
			const v = values[i];
			if (v === undefined) throw new Error(`random called ${i + 1} times, only ${values.length} values given`);
			i += 1;
			return v;
		};
	};

	it("returns a permutation and does not mutate the input", () => {
		const items = ["a", "b", "c"];
		// Fisher-Yates with 0 always swaps i with 0: [a,b,c] -> [c,b,a] -> [b,c,a]
		expect(shuffle(items, seq([0, 0]))).toEqual(["b", "c", "a"]);
		expect(items).toEqual(["a", "b", "c"]);
		expect(shuffle(["only"], seq([]))).toEqual(["only"]);
		expect(shuffle([], seq([]))).toEqual([]);
	});
});

describe("sessionCards", () => {
	const cards = parseCards("n.md", ["- a ;; 1", "- b ;; 2", "- c ;; 3", "- d ;; 4", "- e ;; 5"].join("\n"));
	const [a, b, c, d, e] = cards;
	const at = (due: number): ReviewState => ({ ...fromSm2({ due, interval: 1, ease: 2.5, reps: 1, lapses: 0 }) });
	const questions = (list: { question: string }[]) => list.map((x) => x.question);

	it("keeps due-then-new order when randomOrder is off", () => {
		const states = { [a!.key]: at(NOW - 1000), [b!.key]: at(NOW - 5000) };
		const q = buildQueue(cards, states, NOW, 2);
		expect(questions(q.due)).toEqual(["b", "a"]);
		expect(questions(q.fresh)).toEqual(["c", "d"]);
		expect(questions(sessionCards(q, { randomOrder: false }))).toEqual(["b", "a", "c", "d"]);
	});

	it("shuffles the same capped set when randomOrder is on", () => {
		const states = { [a!.key]: at(NOW - 1000), [b!.key]: at(NOW - 5000) };
		const q = buildQueue(cards, states, NOW, 2);
		const random = () => 0;
		const start = sessionCards(q, { randomOrder: true, random });
		expect(questions(start)).toEqual(["a", "c", "d", "b"]);
		expect([...questions(start)].sort()).toEqual(["a", "b", "c", "d"]);
		expect(questions(start)).not.toEqual(["b", "a", "c", "d"]);
		expect(questions(q.fresh)).toEqual(["c", "d"]);
		expect(e && questions(start).includes(e.question)).toBe(false);
	});
});

describe("parseData", () => {
	const SM2 = { due: NOW, interval: 3, ease: 2.5, reps: 2, lapses: 0 };

	it("falls back to defaults and drops malformed states", () => {
		expect(parseData(undefined).settings.newPerDay).toBe(20);
		const d = parseData({
			settings: { newPerDay: 5 },
			states: { "n.md#x": SM2, bad: { due: "x" }, abc123: { stability: 2 }, def456: { ...review(undefined, "easy", NOW), state: 9 } },
		});
		expect(d.settings.newPerDay).toBe(5);
		expect(Object.keys(d.states)).toEqual(["n.md#x"]);
		expect(d.settings).toMatchObject({ marker: ";;", tags: [], excludedFolders: [], excludedTags: [] });
	});

	it("reads 0.1.0 data and keeps marker/filter settings", () => {
		const old = parseData({ settings: { newPerDay: 7 }, states: {}, newToday: { day: "2026-11-19", count: 2 } });
		expect(old.settings).toEqual({
			newPerDay: 7,
			randomOrder: false,
			autoOptimize: true,
			marker: ";;",
			separator: ";;;",
			stop: "__",
			exclude: ":",
			hideChildrenUnderInlineAnswer: false,
			tags: [],
			excludedFolders: [],
			excludedTags: [],
			gradeNames: { again: "", hard: "", good: "", easy: "" },
		});
		const multi = parseData({ settings: { separator: " ---card--- ", stop: "" } });
		expect(multi.settings).toMatchObject({ separator: "---card---", stop: "__" });
		const d = parseData({ settings: { marker: "::", tags: ["#Cards"], excludedFolders: ["/Archive/"], excludedTags: ["#Private", " 下書き "] } });
		expect(d.settings).toMatchObject({ marker: "::", tags: ["cards"], excludedFolders: ["Archive"], excludedTags: ["private", "下書き"] });
		expect(parseData({ settings: { marker: "a b" } }).settings.marker).toBe(";;");
		expect(parseData({}).settings.exclude).toBe(":");
		expect(parseData({ settings: { exclude: "" } }).settings.exclude).toBe("");
		expect(parseData({ settings: { exclude: " # " } }).settings.exclude).toBe("#");
		expect(parseData(undefined).settings.hideChildrenUnderInlineAnswer).toBe(false);
		expect(parseData({ settings: { hideChildrenUnderInlineAnswer: true } }).settings.hideChildrenUnderInlineAnswer).toBe(true);
		expect(parseData({ settings: { hideChildrenUnderInlineAnswer: "true" } }).settings.hideChildrenUnderInlineAnswer).toBe(false);
		expect(parseData({ settings: { inlineChildren: true } }).settings.hideChildrenUnderInlineAnswer).toBe(false);
	});

	it("migrates v1 (legacy keys) and v2 (block ids) SM-2 states to FSRS", () => {
		const v1 = parseData({ states: { "n.md#x": SM2 } });
		const v2 = parseData({ version: 2, states: { abc123: SM2, "n.md#y": SM2 } });
		expect(v1.version).toBe(3);
		expect(v1.states).toEqual({ "n.md#x": fromSm2(SM2) });
		expect(v2.states).toEqual({ abc123: fromSm2(SM2), "n.md#y": fromSm2(SM2) });
	});

	it("round-trips v3 FSRS states through JSON", () => {
		const s = review(review(undefined, "good", NOW), "good", NOW + 10 * MIN);
		const fresh = review(undefined, "again", NOW);
		const json = JSON.parse(JSON.stringify(parseData({ version: 3, states: { abc123: s, def456: fresh } })));
		expect(parseData(json).states).toEqual({ abc123: s, def456: fresh });
	});

	it("reads 0.4 SM-2 records unchanged in due", () => {
		const raw = { "notes/language/Sample note A.md#abc123xyz": { due: 1795186800000, interval: 1, ease: 2.35, reps: 1, lapses: 0 } };
		const s = Object.values(parseData({ states: raw }).states)[0]!;
		expect(s).toMatchObject({ due: 1795186800000, stability: 1, state: 2 });
		expect(s.difficulty).toBeCloseTo(5.625);
	});

	it("reads randomOrder only when it is the boolean true, otherwise off", () => {
		expect(parseData(undefined).settings.randomOrder).toBe(false);
		expect(parseData({ settings: { randomOrder: true } }).settings.randomOrder).toBe(true);
		expect(parseData({ settings: { randomOrder: false } }).settings.randomOrder).toBe(false);
		expect(parseData({ settings: { randomOrder: "true" } }).settings.randomOrder).toBe(false);
		expect(parseData({ settings: { randomOrder: 1 } }).settings.randomOrder).toBe(false);
	});

	it("reads expandedDecks as its own key, separate from settings and states", () => {
		expect(parseData(undefined).expandedDecks).toEqual([]);
		expect(parseData({ expandedDecks: ["資料", "#資料/語学", "資料", "  ", 3, ""] }).expandedDecks).toEqual(["資料", "資料/語学"]);
		const d = parseData({ settings: { tags: ["x"] }, expandedDecks: ["A/B"] });
		expect(d.expandedDecks).toEqual(["a/b"]);
		expect(d.settings.tags).toEqual(["x"]);
		expect(d.states).toEqual({});
	});
});

describe("review log line", () => {
	it("is one compact JSON object per line", () => {
		const line = logLine(logEntry({ key: "abc123" as never, at: NOW, grade: "hard", before: 2 }));
		expect(line).toBe(`{"k":"abc123","t":${NOW},"r":2,"s":2}\n`);
		expect(line.split("\n")).toHaveLength(2);
		expect(JSON.parse(line)).toEqual({ k: "abc123", t: NOW, r: 2, s: 2 });
	});

	it("escapes legacy keys with paths safely", () => {
		const key = 'a "q".md\n#x';
		const line = logLine(logEntry({ key: key as never, at: 1, grade: "again", before: 0 }));
		expect(line.trimEnd().includes("\n")).toBe(false);
		expect(JSON.parse(line).k).toBe(key);
	});
});

describe("the removed alias settings (0.13.1)", () => {
	it("ignores aliases left in an old data.json, and the next save no longer has them", () => {
		const old = parseData({ settings: { separator: ";;;", separatorAliases: ["%% flash card %%"], stopAliases: ["%% end %%"], newPerDay: 9 } });
		expect(old.settings.newPerDay).toBe(9);
		const saved = JSON.stringify(old);
		expect(saved).not.toContain("Aliases");
		expect(saved).not.toContain("flash card");
		expect(saved).not.toContain("%% end %%");
	});

	it("reads an old alias line as an ordinary line, not a separator", () => {
		const old = parseData({ settings: { separatorAliases: ["%% flash card %%"] } });
		const cards = parseCards("n.md", "Q\n%% flash card %%\nA", syntaxOf(old.settings));
		expect(cards.filter((c) => c.kind === "multi")).toEqual([]);
	});
});
