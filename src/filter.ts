// Pure note filter: which notes "review all" and the badge look at.

export type NoteFilter = {
	/** Lowercase tags without `#`. Empty = every note. */
	tags: string[];
	/** Folder paths without leading/trailing `/`. */
	excludedFolders: string[];
	/** Lowercase tags without `#`. Empty = no tag exclusion. */
	excludedTags: string[];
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

/** True when an excluded folder or an excluded tag keeps the note out of "review all". */
export function isExcluded(path: string, noteTags: readonly string[], filter: NoteFilter): boolean {
	return (
		filter.excludedFolders.some((f) => inFolder(path, f)) ||
		filter.excludedTags.some((ex) => noteTags.some((t) => tagMatches(t, ex)))
	);
}

export function hasWantedTag(noteTags: readonly string[], filter: NoteFilter): boolean {
	return filter.tags.length === 0 || noteTags.some((t) => filter.tags.some((w) => tagMatches(t, w)));
}

/** Whether a note belongs in the "review all" pool (badge, deck picker, and All). */
export function passesFilter(path: string, noteTags: readonly string[], filter: NoteFilter): boolean {
	return !isExcluded(path, noteTags, filter) && hasWantedTag(noteTags, filter);
}
