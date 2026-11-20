// Pure note filter: which notes "review all" and the badge look at.

export type NoteFilter = {
	/** Lowercase tags without `#`. Empty = every note. */
	tags: string[];
	/** Folder paths without leading/trailing `/`. */
	excludedFolders: string[];
};

/** "#a, b ,#c/d" → ["a", "b", "c/d"] */
export function parseTagList(text: string): string[] {
	return text
		.split(/[,\s]+/)
		.map((t) => t.replace(/^#+/, "").trim().toLowerCase())
		.filter((t) => t !== "");
}

/** One folder per line; surrounding slashes and blanks dropped. */
export function parseFolderList(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map((f) => f.trim().replace(/^\/+|\/+$/g, ""))
		.filter((f) => f !== "");
}

function inFolder(path: string, folder: string): boolean {
	return path.startsWith(`${folder}/`);
}

/** Tag `#a/b` matches filter `a` and `a/b`, not `ab`. Case-insensitive. */
export function tagMatches(noteTag: string, wanted: string): boolean {
	const tag = noteTag.replace(/^#+/, "").toLowerCase();
	return tag === wanted || tag.startsWith(`${wanted}/`);
}

export function isExcluded(path: string, filter: NoteFilter): boolean {
	return filter.excludedFolders.some((f) => inFolder(path, f));
}

export function hasWantedTag(noteTags: readonly string[], filter: NoteFilter): boolean {
	return filter.tags.length === 0 || noteTags.some((t) => filter.tags.some((w) => tagMatches(t, w)));
}
