import { describe, expect, it } from "vitest";
import { hasWantedTag, isExcluded, parseFolderList, parseTagList, type NoteFilter } from "../src/filter";

const filter = (tags: string, folders: string): NoteFilter => ({
	tags: parseTagList(tags),
	excludedFolders: parseFolderList(folders),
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
		expect(isExcluded("Templates/a.md", f)).toBe(true);
		expect(isExcluded("Archive/old/deep/b.md", f)).toBe(true);
		expect(isExcluded("Archive/older/c.md", f)).toBe(false);
		expect(isExcluded("TemplatesX/d.md", f)).toBe(false);
		expect(isExcluded("Archive/e.md", f)).toBe(false);
	});
});
