import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX, legacyId, parseCards } from "../src/parser";

const qa = (src: string) => parseCards("note.md", src).map((c) => [c.question, c.answer]);

describe("parseCards", () => {
	it("uses the right side as the answer", () => {
		expect(qa("- 首都は？ ;; 東京")).toEqual([["首都は？", "東京"]]);
	});

	it("uses only the direct children when the right side is empty", () => {
		const src = ["- 三原色 ;;", "  - 赤", "  - 緑", "    - 補足", "  - 青", "- 次の項目"].join("\n");
		expect(qa(src)).toEqual([["三原色", "- 赤\n- 緑\n- 青"]]);
	});

	it("chains nested cards and strips markers from the parent answer", () => {
		const src = ["- 問題 ;;", "\t- 答え", "\t- 答え2 ;;", "\t\t- 答え2の答え"].join("\n");
		expect(qa(src)).toEqual([
			["問題", "- 答え\n- 答え2"],
			["答え2", "- 答え2の答え"],
		]);
	});

	it("shows one level only, as in テスト ;; / テスト1 / テスト2 ;; / テスト3", () => {
		const src = ["- テスト ;;", "", "  - テスト1", "  - テスト2 ;;", "    - テスト3"].join("\n");
		expect(qa(src)).toEqual([
			["テスト", "- テスト1\n- テスト2"],
			["テスト2", "- テスト3"],
		]);
	});

	it("keeps text that belongs to a direct child", () => {
		const src = ["- Q ;;", "  - a", "    続きの行", "  - b", "    - 深い"].join("\n");
		expect(qa(src)).toEqual([["Q", "- a\n  続きの行\n- b"]]);
	});

	it("shows inline child cards as 'Q → A' inside the parent answer", () => {
		const src = ["- 親 ;;", "  - 子 ;; 孫"].join("\n");
		expect(qa(src)).toEqual([
			["親", "- 子 → 孫"],
			["子", "孫"],
		]);
	});

	it("accepts *, +, numbered lists and space or tab indents", () => {
		const src = ["* A ;;", "    1. a1", "    2) a2", "+ B ;; b", "1. C ;;", "\t+ c"].join("\n");
		expect(qa(src)).toEqual([
			["A", "1. a1\n2) a2"],
			["B", "b"],
			["C", "+ c"],
		]);
	});

	it("ignores code blocks, frontmatter, word;;word and inline code", () => {
		const src = [
			"---",
			"tags: [a]",
			"- yaml ;; no",
			"---",
			"```",
			"- in code ;; no",
			"```",
			"- foo;;bar は記号ではない",
			"- 三連 ;;; も記号ではない",
			"- `a ;; b` は記法",
			"- 本物 ;; yes",
		].join("\n");
		expect(qa(src)).toEqual([["本物", "yes"]]);
	});

	it("skips an empty-answer item that has no children", () => {
		expect(qa("- 孤立 ;;\n- 別")).toEqual([]);
	});

	it("keeps code blocks nested inside an answer", () => {
		const src = ["- コード例 ;;", "  ```js", "  - not an item ;; x", "  ```", "  - 説明"].join("\n");
		expect(qa(src)).toEqual([["コード例", "```js\n- not an item ;; x\n```\n- 説明"]]);
	});

	it("handles a deep KJ/kozane style outline", () => {
		const src = [
			"- 学習が続かない理由 ;;",
			"  - 動機 ;;",
			"    - 目的が曖昧",
			"    - 成果が見えない ;;",
			"      - 記録を残していない",
			"      - 比較対象がない",
			"  - 環境 ;;",
			"    - 時間 ;; 通勤が長い",
			"    - 場所",
			"",
			"    - 道具が散らかっている",
			"- 対策 ;; 小さく始める",
		].join("\n");
		const cards = qa(src);
		expect(cards.map((c) => c[0])).toEqual(["学習が続かない理由", "動機", "成果が見えない", "環境", "時間", "対策"]);
		expect(cards[0]?.[1]).toBe(
			[
				"- 動機",
				"- 環境",
			].join("\n"),
		);
		expect(cards[1]?.[1]).toBe("- 目的が曖昧\n- 成果が見えない");
		expect(cards[2]?.[1]).toBe("- 記録を残していない\n- 比較対象がない");
		expect(cards[3]?.[1]).toBe("- 時間 → 通勤が長い\n- 場所\n\n- 道具が散らかっている");
	});

	it("gives stable ids from path + normalized question", () => {
		const [a] = parseCards("x.md", "- 問題  です ;;  A");
		expect(a?.key).toBe(legacyId("x.md", "問題 です"));
		expect(a?.key).not.toBe(legacyId("y.md", "問題 です"));
		expect(parseCards("x.md", "- Q ;; 1\n- Q ;; 2")).toHaveLength(1);
	});

	it("ignores markers inside %% comments, inline or multi-line", () => {
		const src = [
			"- %%コメント;;こめんと%%",
			"- 表 %%メモ;;メモ%% ;; 裏",
			"%%",
			"- 隠し ;; 答え",
			"- 複数行の中 ;;",
			"  - 子",
			"%%",
			"- 外 ;; 有効 %%ここは;;消える%%",
			"- `%%` はコードなので ;; コメントではない",
		].join("\n");
		expect(qa(src)).toEqual([
			["表", "裏"],
			["外", "有効"],
			["`%%` はコードなので", "コメントではない"],
		]);
	});

	it("drops comments from a subtree answer", () => {
		const src = ["- 親 ;;", "  - 見える %%見えない%%", "  %%", "  - 隠し ;; x", "  %%", "  - 最後"].join("\n");
		expect(qa(src)).toEqual([["親", "- 見える \n- 最後"]]);
	});

	it("follows a configured marker, escaped as plain text", () => {
		const src = ["- Q1 :: A1", "- Q2 ;; A2", "- Q3 ?? A3", "- std::vector", "- a.b x.y"].join("\n");
		const with_ = (marker: string) => parseCards("n.md", src, { ...DEFAULT_SYNTAX, marker }).map((c) => c.question);
		expect(with_("::")).toEqual(["Q1"]);
		expect(with_(";;")).toEqual(["Q2"]);
		expect(with_("??")).toEqual(["Q3"]);
		// "." is not a regex wildcard: "a.b" is word.word, "x.y" too, so nothing here.
		expect(with_(".")).toEqual([]);
		expect(parseCards("n.md", "- 問題 . 答え", { ...DEFAULT_SYNTAX, marker: "." }).map((c) => c.answer)).toEqual(["答え"]);
	});

	it("keeps card ids when only the marker changes", () => {
		const before = parseCards("n.md", "- 問題 :: 答え\n- 親 ::\n  - 子", { ...DEFAULT_SYNTAX, marker: "::" }).map((c) => c.key);
		const after = parseCards("n.md", "- 問題 ;; 答え\n- 親 ;;\n  - 子", DEFAULT_SYNTAX).map((c) => c.key);
		expect(after).toEqual(before);
	});

	it("drops child items that start with the exclusion marker, and their descendants, from the parent answer", () => {
		const src = ["- 問題 ;;", "  - : 予想", "  - : 外れた原因", "    - 原因1", "  - 答え1", "  - 答え2"].join("\n");
		expect(qa(src)).toEqual([["問題", "- 答え1\n- 答え2"]]);
	});

	it("treats the space after the exclusion marker as optional", () => {
		const src = ["- 問題 ;;", "  - :予想", "  - 答え"].join("\n");
		expect(qa(src)).toEqual([["問題", "- 答え"]]);
	});

	it("still makes a card from an excluded item that has the marker, without the prefix in the question", () => {
		const src = ["- 問題 ;;", "  - : 外れた原因 ;;", "    - 原因1", "  - 答え1"].join("\n");
		expect(qa(src)).toEqual([
			["問題", "- 答え1"],
			["外れた原因", "- 原因1"],
		]);
	});

	it("keeps the same record key when the exclusion prefix is added or removed", () => {
		const before = parseCards("n.md", "- 親 ;;\n  - 外れた原因 ;;\n    - 原因1\n  - 答え").map((c) => [c.question, c.key]);
		const after = parseCards("n.md", "- 親 ;;\n  - : 外れた原因 ;;\n    - 原因1\n  - 答え").map((c) => [c.question, c.key]);
		expect(after).toEqual(before);
		expect(after.map((c) => c[0])).toEqual(["親", "外れた原因"]);
	});

	it("skips a card whose remaining children are all excluded, same as no answer", () => {
		expect(qa("- 孤立 ;;\n  - : メモ\n    - 下")).toEqual([]);
	});

	it("leaves children starting with the marker in the answer when exclusion is disabled", () => {
		const src = ["- 問題 ;;", "  - : 予想", "  - 答え"].join("\n");
		expect(parseCards("n.md", src, { ...DEFAULT_SYNTAX, exclude: "" }).map((c) => [c.question, c.answer])).toEqual([
			["問題", "- : 予想\n- 答え"],
		]);
	});

	it("follows a configured exclusion marker and does not treat inline answers as excluded", () => {
		const src = ["- 親 ;;", "  - # メモ", "    - 下", "  - 答え", "- インライン ;; : 残る"].join("\n");
		expect(parseCards("n.md", src, { ...DEFAULT_SYNTAX, exclude: "#" }).map((c) => [c.question, c.answer])).toEqual([
			["親", "- 答え"],
			["インライン", ": 残る"],
		]);
	});

	it("drops text that belongs to an excluded child", () => {
		const src = ["- 問題 ;;", "  - : メモ", "    続きの行", "  - 答え"].join("\n");
		expect(qa(src)).toEqual([["問題", "- 答え"]]);
	});

	it("excludes children of a nested card without changing the parent answer beyond that card's heading", () => {
		const src = ["- 親 ;;", "  - 子 ;;", "    - : メモ", "    - 本当の答え"].join("\n");
		expect(qa(src)).toEqual([
			["親", "- 子"],
			["子", "- 本当の答え"],
		]);
	});
});

describe("hideChildrenUnderInlineAnswer", () => {
	const hide = { ...DEFAULT_SYNTAX, hideChildrenUnderInlineAnswer: true };
	const qaHide = (src: string) => parseCards("note.md", src, hide).map((c) => [c.question, c.answer]);

	it("lists one level of child bullets under a same-line answer by default, not grandchildren", () => {
		const src = ["- 問 ;; A", "  - B ;;", "    - C"].join("\n");
		expect(qa(src)).toEqual([
			["問", "A\n- B"],
			["B", "- C"],
		]);
	});

	it("shows only A when the setting is on", () => {
		const src = ["- 問 ;; A", "  - B ;;", "    - C"].join("\n");
		expect(qaHide(src)).toEqual([
			["問", "A"],
			["B", "- C"],
		]);
	});

	it("shows only the child's question, not a same-line answer on that child", () => {
		const src = ["- 問 ;; A", "  - B ;; X"].join("\n");
		expect(qa(src)).toEqual([
			["問", "A\n- B"],
			["B", "X"],
		]);
	});

	it("lists ordinary child bullets under the same-line answer", () => {
		const src = ["- 問 ;; A", "  - B", "  - C"].join("\n");
		expect(qa(src)).toEqual([["問", "A\n- B\n- C"]]);
	});

	it("does not change cards whose answer is the items underneath, even when the setting is on", () => {
		const src = ["- 三原色 ;;", "  - 赤", "  - 緑", "    - 補足", "  - 青"].join("\n");
		expect(qa(src)).toEqual([["三原色", "- 赤\n- 緑\n- 青"]]);
		expect(qaHide(src)).toEqual([["三原色", "- 赤\n- 緑\n- 青"]]);
	});

	it("omits excluded children from under a same-line answer, and keeps the card if only those remain", () => {
		const src = ["- 問 ;; A", "  - : メモ", "    - 下", "  - B"].join("\n");
		expect(qa(src)).toEqual([["問", "A\n- B"]]);
		expect(qa(["- 問 ;; A", "  - : メモ"].join("\n"))).toEqual([["問", "A"]]);
	});

	it("strips a block id from a child listed under a same-line answer", () => {
		const src = ["- 問 ;; A", "  - B ^abc123"].join("\n");
		expect(qa(src)).toEqual([["問", "A\n- B"]]);
	});

	it("keeps text that belongs to a direct child and not a deeper item", () => {
		const src = ["- 問 ;; A", "  - B", "    続きの行", "    - C"].join("\n");
		expect(qa(src)).toEqual([["問", "A\n- B\n  続きの行"]]);
	});
});
