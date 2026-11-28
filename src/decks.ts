// Pure deck list for "Review all notes": an "All" row plus one row per tag (and every
// parent of a nested tag) that has cards. No Obsidian imports.
import { tagMatches } from "./filter";
import type { Card } from "./parser";

export type DeckRow = {
	/** Lowercase tag without #, matched like the tag filter; null = All. */
	tag: string | null;
	/** Display parts: "work/" and "english" for work/english. */
	parent: string;
	name: string;
	depth: number;
	cards: Card[];
};

type Note = { tags: readonly string[]; cards: readonly Card[] };

const strip = (tag: string) => tag.replace(/^#+/, "");

/** Compares tag paths segment by segment, so a/b sorts right after a. */
function byPath(a: string, b: string): number {
	const x = a.split("/");
	const y = b.split("/");
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const c = (x[i] ?? "").localeCompare(y[i] ?? "");
		if (c !== 0) return c;
	}
	return x.length - y.length;
}

/**
 * Rows for the deck picker. A tag row holds the cards of every note with that
 * tag or a tag nested under it. With target tags (the "Target tags" setting), only
 * tags at or under a target get a row; notes are expected to be pre-filtered.
 */
export function deckRows(notes: readonly Note[], targets: readonly string[], allName: string): DeckRow[] {
	const shown = new Map<string, string>();
	for (const note of notes) {
		if (note.cards.length === 0) continue;
		for (const raw of note.tags) {
			const segments = strip(raw).split("/").filter((s) => s !== "");
			for (let i = 1; i <= segments.length; i++) {
				const display = segments.slice(0, i).join("/");
				const key = display.toLowerCase();
				if (targets.length > 0 && !targets.some((t) => tagMatches(key, t))) continue;
				if (!shown.has(key)) shown.set(key, display);
			}
		}
	}
	const rows: DeckRow[] = [{ tag: null, parent: "", name: allName, depth: 0, cards: notes.flatMap((n) => n.cards) }];
	for (const key of [...shown.keys()].sort(byPath)) {
		const display = shown.get(key) ?? key;
		const cut = display.lastIndexOf("/") + 1;
		rows.push({
			tag: key,
			parent: display.slice(0, cut),
			name: display.slice(cut),
			depth: display.split("/").length - 1,
			cards: notes.filter((n) => n.tags.some((t) => tagMatches(strip(t), key))).flatMap((n) => n.cards),
		});
	}
	return rows;
}

/** Tag keys that have at least one nested tag row under them. */
export function parentTags(rows: readonly DeckRow[]): string[] {
	const tags = rows.map((r) => r.tag).filter((t): t is string => t !== null);
	return tags.filter((t) => tags.some((other) => other.startsWith(`${t}/`)));
}

/**
 * Rows shown given which parents are expanded. "All" and top-level tags are
 * always shown. A nested tag is shown only when every ancestor that has a row
 * is in `expanded`. Missing ancestors (e.g. a target filter starts mid-path)
 * are skipped. Default `expanded` is empty: the tree starts collapsed.
 */
export function visibleDeckRows(rows: readonly DeckRow[], expanded: ReadonlySet<string>): DeckRow[] {
	const present = new Set(rows.map((r) => r.tag).filter((t): t is string => t !== null));
	return rows.filter((row) => {
		if (row.tag === null) return true;
		const parts = row.tag.split("/");
		for (let i = 1; i < parts.length; i++) {
			const ancestor = parts.slice(0, i).join("/");
			if (!present.has(ancestor)) continue;
			if (!expanded.has(ancestor)) return false;
		}
		return true;
	});
}
