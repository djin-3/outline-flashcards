import { describe, expect, it } from "vitest";
import { readSubtree, subtreeSpan, writeSubtree } from "../src/edit-range";
import { type Card, parseCards } from "../src/parser";
import { fromSm2 } from "../src/schedule";
import { refreshQueue } from "../src/session";

const M = ";;";
const card = (src: string, question: string): Card => {
	const found = parseCards("n.md", src, M).find((c) => c.question === question);
	if (!found) throw new Error(`no card ${question}`);
	return found;
};
const open = (content: string, c: Card) => {
	const r = readSubtree({ content, card: c, marker: M });
	if (r.kind !== "found") throw new Error("not found");
	return r.text;
};

describe("subtreeSpan", () => {
	it("ends at the first line indented no deeper than the card", () => {
		const lines = ["- a ;;", "  - b", "    - c", "  - d", "- e", "  - f"];
		expect(subtreeSpan(lines, 0)).toEqual({ start: 0, end: 4 });
		expect(subtreeSpan(lines, 1)).toEqual({ start: 1, end: 3 });
		expect(subtreeSpan(lines, 2)).toEqual({ start: 2, end: 3 });
	});

	it("keeps blank lines inside the subtree and drops trailing ones", () => {
		const lines = ["- a ;;", "  - b", "", "  - c", "", "", "- d"];
		expect(subtreeSpan(lines, 0)).toEqual({ start: 0, end: 4 });
	});

	it("is just the card line when nothing is nested", () => {
		expect(subtreeSpan(["- a ;; b", "- c ;; d"], 0)).toEqual({ start: 0, end: 1 });
	});

	it("counts tabs as indent", () => {
		expect(subtreeSpan(["\t- a ;;", "\t\t- b", "\t- c"], 0)).toEqual({ start: 0, end: 2 });
	});
});

describe("readSubtree / writeSubtree", () => {
	const note = ["# メモ", "- 親 ;; ^par001", "  - 子1", "", "  - 子2 ;; 答え", "- 次 ;; x"].join("\n");

	it("shows the card line with its nested children and blank lines", () => {
		expect(open(note, card(note, "親"))).toBe("- 親 ;; ^par001\n  - 子1\n\n  - 子2 ;; 答え");
		expect(open(note, card(note, "子2"))).toBe("  - 子2 ;; 答え");
	});

	it("replaces only the span and leaves the rest of the note alone", () => {
		const c = card(note, "親");
		const shown = open(note, c);
		const edited = "- 親を直した ;; ^par001\n  - 子1\n  - 孫を足す ;; 新しい答え";
		const r = writeSubtree({ content: note, card: c, marker: M, shown, edited });
		expect(r).toEqual({ kind: "saved", content: ["# メモ", edited, "- 次 ;; x"].join("\n") });
	});

	it("finds the card by its block id after lines were added above it", () => {
		const c = card(note, "親");
		const shown = open(note, c);
		const moved = "追記1\n追記2\n" + note;
		const r = writeSubtree({ content: moved, card: c, marker: M, shown, edited: "- 親 ;; ^par001\n  - 子1だけ" });
		expect(r).toEqual({ kind: "saved", content: "追記1\n追記2\n# メモ\n- 親 ;; ^par001\n  - 子1だけ\n- 次 ;; x" });
	});

	it("finds a card without id by its question", () => {
		const c = card(note, "次");
		const r = writeSubtree({ content: "前\n" + note, card: c, marker: M, shown: "- 次 ;; x", edited: "- 次 ;; y" });
		expect(r.kind === "saved" && r.content.endsWith("- 次 ;; y")).toBe(true);
	});

	it("aborts when the span changed since the editor opened", () => {
		const c = card(note, "親");
		const shown = open(note, c);
		const changed = note.replace("子1", "子1（別の所で直した）");
		expect(writeSubtree({ content: changed, card: c, marker: M, shown, edited: "- 親 ;; ^par001" })).toEqual({ kind: "changed" });
	});

	it("aborts when a child was added to the span elsewhere", () => {
		const c = card(note, "子2");
		const shown = open(note, c);
		const grown = note.replace("  - 子2 ;; 答え", "  - 子2 ;; 答え\n    - 別で足した孫");
		expect(writeSubtree({ content: grown, card: c, marker: M, shown, edited: "  - 子2 ;; 直す" })).toEqual({ kind: "changed" });
	});

	it("aborts when the card line is gone", () => {
		const c = card(note, "親");
		const shown = open(note, c);
		const gone = note.replace(" ^par001", "");
		expect(writeSubtree({ content: gone, card: c, marker: M, shown, edited: "x" })).toEqual({ kind: "notFound" });
	});

	it("allows removing the block id in the edit", () => {
		const c = card(note, "親");
		const r = writeSubtree({ content: note, card: c, marker: M, shown: open(note, c), edited: "- 親 ;;\n  - 子1" });
		expect(r.kind === "saved" && r.content.includes("^par001")).toBe(false);
	});

	it("keeps CRLF line endings, inside and around the span", () => {
		const crlf = note.replace(/\n/g, "\r\n") + "\r\n";
		const c = card(crlf, "親");
		const shown = open(crlf, c);
		expect(shown).toBe("- 親 ;; ^par001\n  - 子1\n\n  - 子2 ;; 答え");
		const r = writeSubtree({ content: crlf, card: c, marker: M, shown, edited: "- 親 ;; ^par001\n  - 新" });
		expect(r).toEqual({ kind: "saved", content: "# メモ\r\n- 親 ;; ^par001\r\n  - 新\r\n- 次 ;; x\r\n" });
	});

	it("handles a span at the end of the note with no final newline", () => {
		const c = card(note, "次");
		const r = writeSubtree({ content: note, card: c, marker: M, shown: "- 次 ;; x", edited: "- 次 ;; x\n  - 子を足す ;; y\n" });
		expect(r).toEqual({ kind: "saved", content: note + "\n  - 子を足す ;; y" });
	});

	it("removes the lines when the edit is emptied", () => {
		const c = card(note, "子2");
		const r = writeSubtree({ content: note, card: c, marker: M, shown: open(note, c), edited: "" });
		expect(r).toEqual({ kind: "saved", content: "# メモ\n- 親 ;; ^par001\n  - 子1\n\n- 次 ;; x" });
		const last = card(note, "次");
		const r2 = writeSubtree({ content: note, card: last, marker: M, shown: "- 次 ;; x", edited: "" });
		expect(r2).toEqual({ kind: "saved", content: "# メモ\n- 親 ;; ^par001\n  - 子1\n\n  - 子2 ;; 答え" });
	});
});

describe("a saved edit flows back into the session", () => {
	it("shows the edited question and queues a child card added in the edit", () => {
		const note = "- 首都は ;; 東京 ^tky001\n- 別 ;; x";
		const c = card(note, "首都は");
		const r = writeSubtree({ content: note, card: c, marker: M, shown: open(note, c), edited: "- 日本の首都は？ ;; 東京 ^tky001\n  - 子 ;; 答え" });
		if (r.kind !== "saved") throw new Error(r.kind);
		const after = parseCards("n.md", r.content, M);
		const q = refreshQueue({ queue: [c], path: "n.md", noteCards: after, seen: new Set([c.key]), states: { [c.key]: fromSm2({ due: 0, interval: 1, ease: 2.5, reps: 1, lapses: 0 }) }, newRemaining: 5 });
		expect(q.currentGone).toBe(false);
		expect(q.queue.map((x) => x.question)).toEqual(["日本の首都は？", "子", "別"]);
	});
});
