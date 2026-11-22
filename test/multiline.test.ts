import { describe, expect, it } from "vitest";
import { type BlockId, DEFAULT_SYNTAX, type Syntax, appendBlockId, parseCards } from "../src/parser";
import { relocate } from "../src/session";

const multi = (src: string, syntax: Syntax = DEFAULT_SYNTAX) =>
	parseCards("n.md", src, syntax)
		.filter((c) => c.kind === "multi")
		.map((c) => [c.question, c.answer]);
const lines = (...l: string[]) => l.join("\n");

describe("multi-line cards", () => {
	it("question from the note start, answer to the note end", () => {
		expect(multi(lines("", "光の三原色は", "何？", ";;;", "赤", "緑", "青", ""))).toEqual([["光の三原色は\n何？", "赤\n緑\n青"]]);
	});

	it("skips frontmatter, even one containing the strings", () => {
		const src = lines("---", "tags: [a]", ";;;", "---", "Q", ";;;", "A");
		expect(multi(src)).toEqual([["Q", "A"]]);
	});

	it("a stop line ends the answer and starts the next question", () => {
		const src = lines("前置き", "__", "Q1", ";;;", "A1", "__", "", "Q2", "  ;;;  ", "A2", "__", "あとがき");
		expect(multi(src)).toEqual([
			["Q1", "A1"],
			["Q2", "A2"],
		]);
	});

	it("without a stop, the question starts at the note start", () => {
		expect(multi(lines("メモ", "Q", ";;;", "A"))).toEqual([["メモ\nQ", "A"]]);
	});

	it("a second separator inside an open answer is ignored and stays in the answer", () => {
		expect(multi(lines("Q1", ";;;", "A1", "Q2", ";;;", "A2"))).toEqual([["Q1", "A1\nQ2\n;;;\nA2"]]);
	});

	it("only whole lines count: end of a sentence, bold __x__, mid-line never do", () => {
		const src = lines("文の終わり;;;", "__太字__", "a ;;; b", "____", "Q", ";;;", "A __ B", "__");
		expect(multi(src)).toEqual([["文の終わり;;;\n__太字__\na ;;; b\n____\nQ", "A __ B"]]);
	});

	it("ignores separators and stops inside fenced code", () => {
		const src = lines("Q", "```", ";;;", "__", "```", ";;;", "A", "~~~", "__", "~~~", "続き");
		expect(multi(src)).toEqual([["Q\n```\n;;;\n__\n```", "A\n~~~\n__\n~~~\n続き"]]);
	});

	it("ignores a separator inside an open %% comment", () => {
		expect(multi(lines("%%", ";;;", "%%", "Q", ";;;", "A"))).toEqual([["%%\n;;;\n%%\nQ", "A"]]);
	});

	it("needs a non-empty question and answer", () => {
		expect(multi(lines(";;;", "A"))).toEqual([]);
		expect(multi(lines("Q", ";;;", "", "__"))).toEqual([]);
	});

	it("reads a block id at the end of the separator line", () => {
		const [card] = parseCards("n.md", lines("Q", ";;; ^mul001", "A"));
		expect(card).toMatchObject({ kind: "multi", blockId: "mul001", key: "mul001", line: 1, question: "Q", answer: "A" });
	});

	it("accepts configured aliases, including comments, matched as whole lines", () => {
		const syntax: Syntax = { ...DEFAULT_SYNTAX, separators: [";;;", "%% flash card %%", "<!-- card -->"], stops: ["__", "%% end %%"] };
		const src = lines("Q1", "%% flash card %% ^ali001", "A1", "%% end %%", "Q2", "<!-- card -->", "A2", "%% end %%", "Q3", "%% flash card please %%", "x");
		const cards = parseCards("n.md", src, syntax).filter((c) => c.kind === "multi");
		expect(cards.map((c) => [c.question, c.answer, c.blockId])).toEqual([
			["Q1", "A1", "ali001"],
			["Q2", "A2", null],
		]);
	});

	it("a custom separator and stop replace the defaults", () => {
		const syntax: Syntax = { ...DEFAULT_SYNTAX, separators: ["???"], stops: ["=="] };
		expect(multi(lines("Q", ";;;", "???", "A", "==", "B"), syntax)).toEqual([["Q\n;;;", "A"]]);
	});

	it("outline cards inside a multi card stay their own cards; ;;; is never an outline card", () => {
		const cards = parseCards("n.md", lines("- 単語 ;; word", ";;;", "- 親 ;;", "  - 子"));
		expect(cards.map((c) => [c.kind, c.question, c.answer])).toEqual([
			["outline", "単語", "word"],
			["multi", "- 単語 ;; word", "- 親 ;;\n  - 子"],
			["outline", "親", "- 子"],
		]);
	});
});

describe("multi-line block ids", () => {
	const id = (s: string) => s as BlockId;
	const card = (question: string) => ({ kind: "multi" as const, question, indent: 0 });

	it("appends the id to the separator line only", () => {
		const src = lines("前", "__", "Q", "続き", ";;;", "A");
		const r = appendBlockId({ content: src, card: card("Q\n続き"), syntax: DEFAULT_SYNTAX, newId: id("new001") });
		expect(r).toEqual({ kind: "added", blockId: "new001", content: lines("前", "__", "Q", "続き", ";;; ^new001", "A") });
	});

	it("works with a comment alias and CRLF", () => {
		const syntax: Syntax = { ...DEFAULT_SYNTAX, separators: [";;;", "%% flash card %%"], stops: ["__"] };
		const r = appendBlockId({ content: "Q\r\n%% flash card %%\r\nA", card: card("Q"), syntax, newId: id("new002") });
		expect(r).toMatchObject({ kind: "added", content: "Q\r\n%% flash card %% ^new002\r\nA" });
	});

	it("returns an existing id and never touches outline cards with the same text", () => {
		expect(appendBlockId({ content: lines("Q", ";;; ^old001", "A"), card: card("Q"), syntax: DEFAULT_SYNTAX, newId: id("x") })).toEqual({
			kind: "existing",
			blockId: "old001",
		});
		expect(appendBlockId({ content: "- Q ;; A", card: card("Q"), syntax: DEFAULT_SYNTAX, newId: id("x") }).kind).toBe("notFound");
	});

	it("relocate follows a multi card by block id, and by question within its kind", () => {
		const [before] = parseCards("n.md", lines("Q", ";;; ^mul002", "A"));
		const after = parseCards("n.md", lines("直した Q", "", ";;; ^mul002", "直した A"));
		expect(relocate(before!, after)).toMatchObject({ question: "直した Q", answer: "直した A", line: 2 });
		const [noId] = parseCards("n.md", lines("Q", ";;;", "A"));
		expect(relocate(noId!, parseCards("n.md", "- Q ;; A"))).toBeNull();
	});
});
