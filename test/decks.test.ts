import { describe, expect, it } from "vitest";
import { JA } from "../src/i18n";
import { deckRows, parentTags, visibleDeckRows } from "../src/decks";
import { parseCards } from "../src/parser";

const note = (path: string, tags: string[], n: number) => ({
	tags,
	cards: parseCards(path, Array.from({ length: n }, (_, i) => `- q${i} ;; a`).join("\n")),
});

describe("deckRows", () => {
	const notes = [note("a.md", ["#資料/語学"], 2), note("b.md", ["#資料/語学/音声", "#todo"], 1), note("c.md", ["#数学"], 3), note("d.md", ["#空"], 0)];
	const view = (targets: string[]) =>
		deckRows(notes, targets, JA.deckAllName).map((r) => [r.tag, r.parent + r.name, r.depth, r.cards.length]);

	it("lists すべて, then every tag and parent with cards, parents before children", () => {
		expect(view([])).toEqual([
			[null, "すべて", 0, 6],
			["todo", "todo", 0, 1],
			["数学", "数学", 0, 3],
			["資料", "資料", 0, 3],
			["資料/語学", "資料/語学", 1, 3],
			["資料/語学/音声", "資料/語学/音声", 2, 1],
		]);
	});

	it("a parent row includes nested tags; a sibling prefix does not", () => {
		const rows = deckRows([note("a.md", ["#ab"], 1), note("b.md", ["#a/x"], 2)], [], JA.deckAllName);
		expect(rows.find((r) => r.tag === "a")?.cards).toHaveLength(2);
		expect(rows.find((r) => r.tag === "ab")?.cards).toHaveLength(1);
	});

	it("with target tags, keeps only tags at or under a target", () => {
		expect(view(["資料/語学"]).map((r) => r[0])).toEqual([null, "資料/語学", "資料/語学/音声"]);
	});

	it("splits the display into parent path and last segment, keeping case", () => {
		const [, row] = deckRows([note("a.md", ["#Lang/EN"], 1)], [], JA.deckAllName).slice(1);
		expect(row).toMatchObject({ tag: "lang/en", parent: "Lang/", name: "EN", depth: 1 });
	});
});

describe("visibleDeckRows", () => {
	const notes = [note("a.md", ["#資料/語学"], 2), note("b.md", ["#資料/語学/音声", "#todo"], 1), note("c.md", ["#数学"], 3)];
	const rows = deckRows(notes, [], JA.deckAllName);
	const tags = (expanded: string[]) => visibleDeckRows(rows, new Set(expanded)).map((r) => r.tag);

	it("starts collapsed: すべて and top-level tags only", () => {
		expect(tags([])).toEqual([null, "todo", "数学", "資料"]);
	});

	it("shows a child only when every present ancestor is expanded", () => {
		expect(tags(["資料"])).toEqual([null, "todo", "数学", "資料", "資料/語学"]);
		expect(tags(["資料", "資料/語学"])).toEqual([null, "todo", "数学", "資料", "資料/語学", "資料/語学/音声"]);
		expect(tags(["資料/語学"])).toEqual([null, "todo", "数学", "資料"]);
	});

	it("skips missing ancestors when a target filter starts mid-path", () => {
		const filtered = deckRows(notes, ["資料/語学"], JA.deckAllName);
		expect(visibleDeckRows(filtered, new Set()).map((r) => r.tag)).toEqual([null, "資料/語学"]);
		expect(visibleDeckRows(filtered, new Set(["資料/語学"])).map((r) => r.tag)).toEqual([null, "資料/語学", "資料/語学/音声"]);
	});
});

describe("parent tag counts and children", () => {
	it("counts each card once when a note has both a parent and a child tag", () => {
		const rows = deckRows([note("a.md", ["#資料", "#資料/語学"], 2), note("b.md", ["#資料/語学/音声"], 1)], [], JA.deckAllName);
		expect(rows.find((r) => r.tag === "資料")?.cards).toHaveLength(3);
		expect(rows.find((r) => r.tag === "資料/語学")?.cards).toHaveLength(3);
		expect(rows.find((r) => r.tag === "資料/語学/音声")?.cards).toHaveLength(1);
	});

	it("lists only tags that have a nested tag underneath", () => {
		const rows = deckRows([note("a.md", ["#資料/語学/音声"], 1), note("b.md", ["#数学"], 1)], [], JA.deckAllName);
		expect(parentTags(rows)).toEqual(["資料", "資料/語学"]);
	});
});
