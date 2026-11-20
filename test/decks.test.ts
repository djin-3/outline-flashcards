import { describe, expect, it } from "vitest";
import { deckRows } from "../src/decks";
import { parseCards } from "../src/parser";

const note = (path: string, tags: string[], n: number) => ({
	tags,
	cards: parseCards(path, Array.from({ length: n }, (_, i) => `- q${i} ;; a`).join("\n")),
});

describe("deckRows", () => {
	const notes = [note("a.md", ["#資料/語学"], 2), note("b.md", ["#資料/語学/音声", "#todo"], 1), note("c.md", ["#数学"], 3), note("d.md", ["#空"], 0)];
	const view = (targets: string[]) =>
		deckRows(notes, targets).map((r) => [r.tag, r.parent + r.name, r.depth, r.cards.length]);

	it("lists 全タグ, then every tag and parent with cards, parents before children", () => {
		expect(view([])).toEqual([
			[null, "全タグ", 0, 6],
			["todo", "todo", 0, 1],
			["数学", "数学", 0, 3],
			["資料", "資料", 0, 3],
			["資料/語学", "資料/語学", 1, 3],
			["資料/語学/音声", "資料/語学/音声", 2, 1],
		]);
	});

	it("a parent row includes nested tags; a sibling prefix does not", () => {
		const rows = deckRows([note("a.md", ["#ab"], 1), note("b.md", ["#a/x"], 2)], []);
		expect(rows.find((r) => r.tag === "a")?.cards).toHaveLength(2);
		expect(rows.find((r) => r.tag === "ab")?.cards).toHaveLength(1);
	});

	it("with target tags, keeps only tags at or under a target", () => {
		expect(view(["資料/語学"]).map((r) => r[0])).toEqual([null, "資料/語学", "資料/語学/音声"]);
	});

	it("splits the display into parent path and last segment, keeping case", () => {
		const [, row] = deckRows([note("a.md", ["#Lang/EN"], 1)], []).slice(1);
		expect(row).toMatchObject({ tag: "lang/en", parent: "Lang/", name: "EN", depth: 1 });
	});
});
