import { describe, expect, it } from "vitest";
import { CardIndex, type IndexProgress, type IndexedFile } from "../src/card-index";
import { DEFAULT_SETTINGS, syntaxOf } from "../src/data";

const files: IndexedFile[] = ["a.md", "b.md", "c.md"].map((path) => ({ path, extension: "md", stat: { mtime: 1 } }));
const vault = { getMarkdownFiles: () => files, cachedRead: async () => "- q ;; a" };

describe("CardIndex progress", () => {
	it("reports 0 of n, then each note read", async () => {
		const index = new CardIndex(vault, () => syntaxOf(DEFAULT_SETTINGS));
		const seen: IndexProgress[] = [];
		index.onProgress((p) => seen.push(p));
		await index.ready();
		expect(seen[0]).toEqual({ read: 0, total: 3 });
		expect(seen.at(-1)).toEqual({ read: 3, total: 3 });
		expect(seen).toHaveLength(4);
	});

	it("a late listener gets the last value at once, and stops after unsubscribing", async () => {
		const index = new CardIndex(vault, () => syntaxOf(DEFAULT_SETTINGS));
		await index.ready();
		const seen: IndexProgress[] = [];
		const stop = index.onProgress((p) => seen.push(p));
		expect(seen).toEqual([{ read: 3, total: 3 }]);
		stop();
		await index.reload();
		expect(seen).toHaveLength(1);
	});
});
