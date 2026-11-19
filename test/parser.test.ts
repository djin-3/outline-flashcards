import { describe, expect, it } from "vitest";
import { cardId, parseCards } from "../src/parser";

const qa = (src: string) => parseCards("note.md", src).map((c) => [c.question, c.answer]);

describe("parseCards", () => {
	it("uses the right side as the answer", () => {
		expect(qa("- 首都は？ :: 東京")).toEqual([["首都は？", "東京"]]);
	});

	it("uses the child subtree when the right side is empty", () => {
		const src = ["- 三原色 ::", "  - 赤", "  - 緑", "    - 補足", "  - 青", "- 次の項目"].join("\n");
		expect(qa(src)).toEqual([["三原色", "- 赤\n- 緑\n  - 補足\n- 青"]]);
	});

	it("chains nested cards and strips markers from the parent answer", () => {
		const src = ["- 問題 ::", "\t- 答え", "\t- 答え2 ::", "\t\t- 答え2の答え"].join("\n");
		expect(qa(src)).toEqual([
			["問題", "- 答え\n- 答え2\n\t- 答え2の答え"],
			["答え2", "- 答え2の答え"],
		]);
	});

	it("shows inline child cards as 'Q → A' inside the parent answer", () => {
		const src = ["- 親 ::", "  - 子 :: 孫"].join("\n");
		expect(qa(src)).toEqual([
			["親", "- 子 → 孫"],
			["子", "孫"],
		]);
	});

	it("accepts *, +, numbered lists and space or tab indents", () => {
		const src = ["* A ::", "    1. a1", "    2) a2", "+ B :: b", "1. C ::", "\t+ c"].join("\n");
		expect(qa(src)).toEqual([
			["A", "1. a1\n2) a2"],
			["B", "b"],
			["C", "+ c"],
		]);
	});

	it("ignores code blocks, frontmatter, std::vector and inline code", () => {
		const src = [
			"---",
			"tags: [a]",
			"- yaml :: no",
			"---",
			"```",
			"- in code :: no",
			"```",
			"- C++ の std::vector とは",
			"- `a :: b` は記法",
			"- 本物 :: yes",
		].join("\n");
		expect(qa(src)).toEqual([["本物", "yes"]]);
	});

	it("skips an empty-answer item that has no children", () => {
		expect(qa("- 孤立 ::\n- 別")).toEqual([]);
	});

	it("keeps code blocks nested inside an answer", () => {
		const src = ["- コード例 ::", "  ```js", "  - not an item :: x", "  ```", "  - 説明"].join("\n");
		expect(qa(src)).toEqual([["コード例", "```js\n- not an item :: x\n```\n- 説明"]]);
	});

	it("handles a deep KJ/kozane style outline", () => {
		const src = [
			"- 学習が続かない理由 ::",
			"  - 動機 ::",
			"    - 目的が曖昧",
			"    - 成果が見えない ::",
			"      - 記録を残していない",
			"      - 比較対象がない",
			"  - 環境 ::",
			"    - 時間 :: 通勤が長い",
			"    - 場所",
			"",
			"    - 道具が散らかっている",
			"- 対策 :: 小さく始める",
		].join("\n");
		const cards = qa(src);
		expect(cards.map((c) => c[0])).toEqual(["学習が続かない理由", "動機", "成果が見えない", "環境", "時間", "対策"]);
		expect(cards[0]?.[1]).toBe(
			[
				"- 動機",
				"  - 目的が曖昧",
				"  - 成果が見えない",
				"    - 記録を残していない",
				"    - 比較対象がない",
				"- 環境",
				"  - 時間 → 通勤が長い",
				"  - 場所",
				"",
				"  - 道具が散らかっている",
			].join("\n"),
		);
		expect(cards[2]?.[1]).toBe("- 記録を残していない\n- 比較対象がない");
		expect(cards[3]?.[1]).toBe("- 時間 → 通勤が長い\n- 場所\n\n- 道具が散らかっている");
	});

	it("gives stable ids from path + normalized question", () => {
		const [a] = parseCards("x.md", "- 問題  です ::  A");
		expect(a?.id).toBe(cardId("x.md", "問題 です"));
		expect(a?.id).not.toBe(cardId("y.md", "問題 です"));
		expect(parseCards("x.md", "- Q :: 1\n- Q :: 2")).toHaveLength(1);
	});
});
