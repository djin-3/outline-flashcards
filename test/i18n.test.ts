import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { EN, JA, type Messages, languageOf, messagesFor } from "../src/i18n";

const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

/** One set of arguments for every message that is a function. A new function message must be added here. */
const SAMPLES: Record<string, unknown[]> = {
	noteNotFound: ["a/b.md"],
	ratingNotSaved: ["the note was not found", "a/b.md", "Q"],
	openWithoutId: ["why"],
	indexWarning: [{ kind: "some", count: 3 }],
	confirmClean: [2],
	cleaned: [2],
	badgeLabel: [3, 4],
	reviewDone: [5],
	minutes: [10],
	hours: [2],
	days: [3],
	months: [2],
	years: [1.5],
	deckCountLabel: [2, 9],
	deckLoadError: ["disk full"],
	markerDesc: [";;"],
	newPerDayDesc: [20],
	separatorDesc: [";;;"],
	stopDesc: ["__"],
	excludeDesc: [":"],
	fsrsPreviousDesc: ["prev"],
	paramsOptimized: ["FSRS-6", "2026-11-28", 120],
	paramsOptimizedBare: ["FSRS-6", "2026-11-28", 120],
	autoLast: ["2026-11-28", "detail"],
	optimizedNotice: [0.4543, 0.4361],
	failedDetail: ["train", "reason"],
	judgeNumbers: [450, "the default weights", 0.45, 0.43],
	judgeBetter: ["numbers", 3, 3],
	judgeNoGain: ["numbers"],
	judgeUnstable: ["numbers", 2, 3],
	tooFewDetail: [80],
	notWasm: [12, "3c 21"],
};

/** Every string a message can produce with the sample arguments, with the key it came from. */
function texts(m: Messages): [string, string][] {
	const out: [string, string][] = [];
	const add = (key: string, value: unknown) => {
		if (typeof value === "string") out.push([key, value]);
		else if (typeof value === "function") out.push([key, (value as (...a: unknown[]) => string)(...(SAMPLES[key] ?? []))]);
		else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) add(`${key}.${k}`, v);
	};
	for (const [key, value] of Object.entries(m)) add(key, value);
	return out;
}

describe("message catalogs", () => {
	it("English and Japanese have the same keys, and the same kind of value under each", () => {
		const shape = (m: Messages) => Object.entries(m).map(([k, v]) => [k, typeof v, typeof v === "object" ? Object.keys(v).sort() : typeof v === "function" ? v.length : null]);
		expect(shape(EN)).toEqual(shape(JA));
	});

	it("every message that is a function has sample arguments in this test", () => {
		const functions = Object.entries(JA).filter(([, v]) => typeof v === "function").map(([k]) => k);
		expect(functions.sort()).toEqual(Object.keys(SAMPLES).sort());
	});

	it("English has no Japanese character in any message", () => {
		for (const [key, text] of texts(EN)) expect([key, JAPANESE.test(text)]).toEqual([key, false]);
		expect(texts(EN).length).toBeGreaterThan(100);
	});

	it("English messages are not empty and are not left as the Japanese text", () => {
		const ja = new Map(texts(JA));
		const same = texts(EN).filter(([key, text]) => text.trim() === "" || ja.get(key) === text).map(([key]) => key);
		expect(same).toEqual([]);
	});

	it("Japanese keeps the wording of earlier versions", () => {
		expect(JA.ratingNotSaved(JA.why["note-missing"], "a.md", "Q")).toBe("Outline Flashcards: ノートが見つからないので評価を保存しませんでした（a.md「Q」）");
		expect(JA.optimizedNotice(0.4543, 0.4361)).toBe("Outline Flashcards: パラメータを最適化しました（予測のはずれ 0.454 → 0.436）");
		expect(JA.badgeLabel(3, 4)).toBe("Outline Flashcards: 全ノートを復習（期限 3 / 新規 4）");
		expect(JA.reviewDone(5)).toBe("おつかれさま。5 回復習しました。");
		expect([JA.minutes(10), JA.hours(2), JA.days(3), JA.months(2), JA.years(1.5)]).toEqual(["10分", "2時間", "3日", "2か月", "1.5年"]);
		expect(JA.indexWarning({ kind: "some", count: 3 })).toBe("Outline Flashcards: 3 件のノートを読めませんでした");
		expect(JA.indexWarning({ kind: "one", path: "a.md" })).toBe("Outline Flashcards: a.md を読めませんでした");
		expect(JA.confirmClean(2)).toBe("どのノートにも対応するカードがない記録が 2 件あります。消しますか？（元に戻せません）");
	});

	it("the previous-weights line is the in-use line without its 'is in use' words", () => {
		expect(JA.paramsOptimizedBare("FSRS-6", "2026-11-28", 120)).toBe("最適化したパラメータ（FSRS-6）。2026-11-28 に、学習に使った復習 120 件から計算しました。");
		expect(EN.paramsOptimizedBare("FSRS-6", "2026-11-28", 120)).toBe("Optimized weights (FSRS-6), computed on 2026-11-28 from 120 reviews used for training.");
	});

	it("English counts one and many correctly", () => {
		expect(EN.reviewDone(1)).toBe("All done. You reviewed 1 card.");
		expect(EN.reviewDone(2)).toBe("All done. You reviewed 2 cards.");
		expect(EN.cleaned(1)).toBe("Deleted 1 record");
		expect(EN.cleaned(3)).toBe("Deleted 3 records");
		expect(EN.confirmClean(1)).toContain("1 record has");
		expect(EN.indexWarning({ kind: "some", count: 1 })).toBe("Outline Flashcards: Could not read 1 note");
	});
});

describe("languageOf", () => {
	it("is Japanese only for a Japanese language code", () => {
		expect(["ja", "ja-JP", "JA", "ja_JP"].map(languageOf)).toEqual(["ja", "ja", "ja", "ja"]);
		expect(["en", "en-GB", "zh", "zh-TW", "ko", "de", "jam", "", null, undefined].map((c) => languageOf(c))).toEqual(Array(10).fill("en"));
	});

	it("messagesFor gives the catalog of that language", () => {
		expect(messagesFor("ja")).toBe(JA);
		expect(messagesFor("en")).toBe(EN);
	});
});

describe("source", () => {
	it("has no Japanese text in a string or template literal outside src/i18n.ts", () => {
		const found: string[] = [];
		for (const name of readdirSync("src").filter((n) => n.endsWith(".ts") && n !== "i18n.ts")) {
			const file = ts.createSourceFile(name, readFileSync(`src/${name}`, "utf8"), ts.ScriptTarget.Latest, true);
			const visit = (node: ts.Node) => {
				const isText = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
				if (isText && JAPANESE.test(node.text)) found.push(`${name}: ${node.text.slice(0, 40)}`);
				ts.forEachChild(node, visit);
			};
			visit(file);
		}
		expect(found).toEqual([]);
	});
});
