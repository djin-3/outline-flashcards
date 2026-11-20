import { describe, expect, it } from "vitest";
import { parseData } from "../src/data";
import { type BlockId, type Card, DEFAULT_SYNTAX, appendBlockId, dedupeAcrossNotes, isBlockId, legacyId, parseCards } from "../src/parser";
import { migrateLegacy, moveLegacyKeys, stateOf, unusedKeys, withReview } from "../src/records";
import { buildQueue, fromSm2, review } from "../src/schedule";

const id = (text: string): BlockId => {
	if (!isBlockId(text)) throw new Error(text);
	return text;
};
const NOW = new Date(2026, 10, 20, 9, 0).getTime();
const SM2 = { due: NOW - 1, interval: 3, ease: 2.5, reps: 2, lapses: 0 };
const S = fromSm2(SM2);

describe("block ids in the parser", () => {
	it("reads a trailing ^id and keeps it out of question and answer", () => {
		const [card] = parseCards("n.md", "- 首都は？ ;; 東京 ^abc123");
		expect(card).toMatchObject({ question: "首都は？", answer: "東京", blockId: "abc123", key: "abc123" });
	});

	it("reads an id on an empty-answer card and strips child ids from the parent answer", () => {
		const src = ["- 親 ;; ^p00001", "  - 子 ^c00001", "  - 子2 ;; ^c00002", "    - 孫 ^g00001"].join("\n");
		const cards = parseCards("n.md", src);
		expect(cards.map((c) => [c.question, c.answer, c.blockId])).toEqual([
			["親", "- 子\n- 子2", "p00001"],
			["子2", "- 孫", "c00002"],
		]);
	});

	it("keeps the same key when the question is edited", () => {
		const [a] = parseCards("n.md", "- 光の三原色は ;; 赤緑青 ^rgb001");
		const [b] = parseCards("moved/n2.md", "- 光の三原色は何？ ;; 赤・緑・青 ^rgb001");
		expect(b?.key).toBe(a?.key);
	});

	it("uses the legacy id while a card has no block id", () => {
		const [card] = parseCards("n.md", "- Q ;; A");
		expect(card).toMatchObject({ blockId: null, key: legacyId("n.md", "Q"), legacyId: legacyId("n.md", "Q") });
	});

	it("ignores a block id that is not at the very end or has no space", () => {
		expect(parseCards("n.md", "- Q ;; A^abc")[0]?.blockId).toBeNull();
		expect(parseCards("n.md", "- Q ;; ^abc A")[0]?.blockId).toBeNull();
	});

	it("keeps only the first copy of a duplicated block id, in a note and across notes", () => {
		const inNote = parseCards("n.md", "- A ;; 1 ^dup001\n- B ;; 2 ^dup001");
		expect(inNote.map((c) => c.question)).toEqual(["A"]);
		const notes = new Map<string, Card[]>([
			["b.md", parseCards("b.md", "- B ;; 2 ^dup001\n- C ;; 3")],
			["a.md", parseCards("a.md", "- A ;; 1 ^dup001")],
		]);
		expect(dedupeAcrossNotes(notes).map((c) => `${c.path}:${c.question}`)).toEqual(["a.md:A", "b.md:C"]);
	});
});

describe("appendBlockId", () => {
	const note = ["# 見出し", "- 親 ;;", "\t- 子 ;; 答え", "\t- 別", "- 子 ;; 同名だが浅い", "最後の行  "].join("\n");

	it("appends ' ^id' to the target line only", () => {
		const r = appendBlockId({ content: note, card: { kind: "outline", question: "子", indent: 4 }, syntax: DEFAULT_SYNTAX, newId: id("new001") });
		expect(r.kind).toBe("added");
		if (r.kind !== "added") return;
		const before = note.split("\n");
		const after = r.content.split("\n");
		expect(after).toHaveLength(before.length);
		after.forEach((line, i) => expect(line).toBe(i === 2 ? `${before[2]} ^new001` : before[i]));
		expect(parseCards("n.md", r.content).find((c) => c.question === "子" && c.indent === 4)?.blockId).toBe("new001");
	});

	it("finds the line again after lines above were added", () => {
		const shifted = `メモ\nメモ2\n${note}`;
		const r = appendBlockId({ content: shifted, card: { kind: "outline", question: "親", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new002") });
		expect(r.kind === "added" && r.content.split("\n")[3]).toBe("- 親 ;; ^new002");
	});

	it("keeps CRLF line endings and trailing text untouched", () => {
		const crlf = "- Q ;; A %%memo%%\r\n- R ;; B\r\n";
		const r = appendBlockId({ content: crlf, card: { kind: "outline", question: "Q", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new003") });
		expect(r.kind === "added" && r.content).toBe("- Q ;; A %%memo%% ^new003\r\n- R ;; B\r\n");
	});

	it("returns an existing id instead of writing", () => {
		const r = appendBlockId({ content: "- Q ;; A ^mine01", card: { kind: "outline", question: "Q", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new004") });
		expect(r).toEqual({ kind: "existing", blockId: "mine01" });
	});

	it("does not write when the target is ambiguous or missing", () => {
		const twice = "- Q ;; A\n- Q ;; B";
		expect(appendBlockId({ content: twice, card: { kind: "outline", question: "Q", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new005") }).kind).toBe("ambiguous");
		expect(appendBlockId({ content: twice, card: { kind: "outline", question: "直した", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new005") }).kind).toBe("notFound");
		// Inside a code block or comment it is not a card line.
		const hidden = "```\n- Q ;; A\n```\n%%\n- R ;; B\n%%";
		expect(appendBlockId({ content: hidden, card: { kind: "outline", question: "Q", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new005") }).kind).toBe("notFound");
		expect(appendBlockId({ content: hidden, card: { kind: "outline", question: "R", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new005") }).kind).toBe("notFound");
	});

	it("refuses when the id would land inside an open comment", () => {
		const open = "- Q ;; A %%start\nstill comment%%";
		expect(appendBlockId({ content: open, card: { kind: "outline", question: "Q", indent: 0 }, syntax: DEFAULT_SYNTAX, newId: id("new006") }).kind).toBe("notFound");
	});
});

describe("records", () => {
	const [card] = parseCards("n.md", "- Q ;; A");
	if (!card) throw new Error("no card");

	it("migrates a 0.2 legacy record when the block id is first written", () => {
		const states = parseData({ states: { [card.legacyId]: SM2 } }).states;
		expect(stateOf(card, states)).toEqual(S);
		const next = review(stateOf(card, states), "good", NOW);
		const after = withReview(states, card, id("blk001"), next);
		expect(after).toEqual({ blk001: next });
	});

	it("moves a legacy record onto a newly written id (before the question is edited)", () => {
		const states = { [card.legacyId]: S };
		expect(migrateLegacy(states, card, id("edt001"))).toEqual({ edt001: S });
		expect(migrateLegacy({}, card, id("edt001"))).toBeNull();
		expect(migrateLegacy({ ...states, [id("edt001")]: S }, card, id("edt001"))).toBeNull();
	});

	it("finds a legacy record for a card whose id the user typed by hand", () => {
		const [typed] = parseCards("n.md", "- Q ;; A ^hand01");
		if (!typed) throw new Error("no card");
		const states = { [typed.legacyId]: S };
		expect(stateOf(typed, states)).toEqual(S);
		expect(buildQueue([typed], states, NOW, 0).due).toHaveLength(1);
	});

	it("lists records no card refers to", () => {
		const cards = parseCards("n.md", "- A ;; 1 ^keep01\n- B ;; 2");
		const states = { keep01: S, gone01: S, [legacyId("n.md", "B")]: S, [legacyId("old.md", "X")]: S };
		expect(unusedKeys(states, cards).sort()).toEqual(["gone01", legacyId("old.md", "X")].sort());
	});

	it("moves only legacy keys of the renamed note", () => {
		const states = { abc123: S, [legacyId("a.md", "Q")]: S, [legacyId("ab.md", "Q")]: S };
		const moved = moveLegacyKeys(states, "a.md", "dir/a.md");
		expect(Object.keys(moved ?? {}).sort()).toEqual(["abc123", legacyId("ab.md", "Q"), legacyId("dir/a.md", "Q")].sort());
		expect(moveLegacyKeys({ [id("abc123")]: S }, "a.md", "b.md")).toBeNull();
	});

	it("reads version 1 data and writes version 3", () => {
		const v1 = parseData({ settings: { newPerDay: 5 }, states: { "n.md#x": SM2, "bad key!": SM2 } });
		expect(v1.version).toBe(3);
		expect(Object.keys(v1.states)).toEqual(["n.md#x"]);
	});
});
