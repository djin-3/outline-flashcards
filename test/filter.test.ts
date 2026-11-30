import { describe, expect, it } from "vitest";
import { hasWantedTag, isExcluded, parseFolderList, parseTagList, passesFilter, type NoteFilter } from "../src/filter";

const filter = (tags: string, folders: string, excludedTags = ""): NoteFilter => ({
	tags: parseTagList(tags),
	excludedFolders: parseFolderList(folders),
	excludedTags: parseTagList(excludedTags),
});

describe("note filter", () => {
	it("parses tag and folder settings", () => {
		expect(parseTagList("#flashcards, 英単語 ,,#Lang/EN")).toEqual(["flashcards", "英単語", "lang/en"]);
		expect(parseFolderList(" Templates \n/Archive/old/\n\n")).toEqual(["Templates", "Archive/old"]);
	});

	it("includes every note when no tags are set", () => {
		expect(hasWantedTag([], filter("", ""))).toBe(true);
	});

	it("matches tags with or without #, nested tags and case", () => {
		const f = filter("flashcards, 英単語", "");
		expect(hasWantedTag(["#flashcards"], f)).toBe(true);
		expect(hasWantedTag(["#Flashcards/english"], f)).toBe(true);
		expect(hasWantedTag(["#英単語"], f)).toBe(true);
		expect(hasWantedTag(["#flashcardsx"], f)).toBe(false);
		expect(hasWantedTag([], f)).toBe(false);
		expect(hasWantedTag(["#flashcards"], filter("flashcards/english", ""))).toBe(false);
	});

	it("excludes everything under an excluded folder, not look-alike names", () => {
		const f = filter("", "Templates\nArchive/old");
		expect(isExcluded("Templates/a.md", [], f)).toBe(true);
		expect(isExcluded("Archive/old/deep/b.md", [], f)).toBe(true);
		expect(isExcluded("Archive/older/c.md", [], f)).toBe(false);
		expect(isExcluded("TemplatesX/d.md", [], f)).toBe(false);
		expect(isExcluded("Archive/e.md", [], f)).toBe(false);
	});

	it("excludes notes with an excluded tag, including nested tags, not look-alike names", () => {
		const f = filter("", "", "private, 下書き");
		expect(isExcluded("n.md", ["#private"], f)).toBe(true);
		expect(isExcluded("n.md", ["#Private/diary"], f)).toBe(true);
		expect(isExcluded("n.md", ["#下書き"], f)).toBe(true);
		expect(isExcluded("n.md", ["#privatefoo"], f)).toBe(false);
		expect(isExcluded("n.md", ["#private-notes"], f)).toBe(false);
		expect(isExcluded("n.md", [], f)).toBe(false);
		expect(isExcluded("n.md", ["#private"], filter("", "", "private/diary"))).toBe(false);
	});

	it("excludes a note when either an excluded folder or an excluded tag matches", () => {
		const f = filter("", "Templates", "private");
		expect(isExcluded("Templates/a.md", [], f)).toBe(true);
		expect(isExcluded("notes/a.md", ["#private"], f)).toBe(true);
		expect(isExcluded("notes/a.md", ["#ok"], f)).toBe(false);
	});

	it("drops a note from the pool when it has a target tag and an excluded tag or folder", () => {
		expect(passesFilter("n.md", ["#flashcards", "#private"], filter("flashcards", "", "private"))).toBe(false);
		expect(passesFilter("n.md", ["#flashcards"], filter("flashcards", "", "private"))).toBe(true);
		expect(passesFilter("Templates/a.md", ["#flashcards"], filter("flashcards", "Templates", ""))).toBe(false);
		expect(passesFilter("n.md", [], filter("", "", ""))).toBe(true);
	});
});
