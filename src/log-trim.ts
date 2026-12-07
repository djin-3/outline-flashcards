// What to keep in the two log files so they stop growing. Pure.
import type { LogEntry } from "./review-log";

export const ERROR_LOG_FILE = "error-log.jsonl";

const DAY = 86_400_000;

/** A card whose last rating is older than this is left out of the log. */
export const REVIEW_KEEP_MS = 730 * DAY;
/** Hard cap on review-log lines (about 7 MB), so parsing stays quick on a phone. */
export const REVIEW_MAX_LINES = 100_000;

export type ReviewTrim = {
	/** The entries to keep, in their original order. */
	keep: LogEntry[];
	droppedCards: number;
	droppedEntries: number;
};

type CardInfo = { key: string; last: number; count: number; trainable: boolean; firstT: number };

function cardsOf(entries: readonly LogEntry[]): Map<string, CardInfo> {
	const cards = new Map<string, CardInfo>();
	for (const e of entries) {
		const c = cards.get(e.k);
		if (!c) cards.set(e.k, { key: e.k, last: e.t, count: 1, trainable: e.s === 0, firstT: e.t });
		else {
			c.count++;
			if (e.t > c.last) c.last = e.t;
			// The first rating is the earliest one by time, wherever it sits in the file.
			if (e.t < c.firstT) {
				c.firstT = e.t;
				c.trainable = e.s === 0;
			}
		}
	}
	return cards;
}

/**
 * Whole cards only, never part of a card's history: a card whose history starts
 * in the middle cannot be trained on, so cutting the old end of a card would
 * only turn a usable card into a useless one.
 *
 * Over `maxLines`, cards go until it fits. Cards that cannot be trained on
 * (their first logged rating was not on a new card) go first, then the cards
 * least recently reviewed. The entries left keep their original order.
 */
export function capReviewLog(entries: readonly LogEntry[], maxLines: number): ReviewTrim {
	if (entries.length <= maxLines) return { keep: [...entries], droppedCards: 0, droppedEntries: 0 };
	const order = [...cardsOf(entries).values()].sort((a, b) => Number(a.trainable) - Number(b.trainable) || a.last - b.last);
	const dropped = new Set<string>();
	let kept = entries.length;
	for (const c of order) {
		if (kept <= maxLines) break;
		dropped.add(c.key);
		kept -= c.count;
	}
	return { keep: entries.filter((e) => !dropped.has(e.k)), droppedCards: dropped.size, droppedEntries: entries.length - kept };
}

/**
 * What review-log.jsonl keeps. A card whose last rating is more than two years
 * old is dropped, all of it; a card still being reviewed keeps its whole
 * history, however old its start. Then `capReviewLog` bounds the size.
 */
export function trimReviewLog(entries: readonly LogEntry[], now: number): ReviewTrim {
	const cards = cardsOf(entries);
	const stale = new Set([...cards.values()].filter((c) => now - c.last > REVIEW_KEEP_MS).map((c) => c.key));
	const fresh = stale.size === 0 ? [...entries] : entries.filter((e) => !stale.has(e.k));
	const capped = capReviewLog(fresh, REVIEW_MAX_LINES);
	return { keep: capped.keep, droppedCards: stale.size + capped.droppedCards, droppedEntries: entries.length - capped.keep.length };
}

/** error-log is cut to the last ERROR_KEEP_LINES lines once it passes ERROR_MAX_LINES. */
export const ERROR_MAX_LINES = 600;
export const ERROR_KEEP_LINES = 300;

/** The text to keep, or null when the log is short enough to leave alone. */
export function trimErrorLog(text: string): string | null {
	const lines = text.split("\n").filter((l) => l.trim() !== "");
	if (lines.length <= ERROR_MAX_LINES) return null;
	return lines.slice(-ERROR_KEEP_LINES).join("\n") + "\n";
}

/** Trimming and the log scan run at most this often. */
export const TRIM_EVERY_MS = 7 * DAY;

/** Due when never run, a week has passed, or the saved time is in the future (a clock set back). */
export function trimDue(now: number, trimmedAt: number): boolean {
	return trimmedAt <= 0 || trimmedAt > now || now - trimmedAt >= TRIM_EVERY_MS;
}

/**
 * What to write after a trim computed from `readText`, given the file as it is
 * now. Lines appended since are kept after the trimmed text; any other change
 * means the trim is computed again from the current text.
 */
export function mergeTrim(readText: string, nowText: string, trimmed: string, retrim: (text: string) => string | null): string | null {
	if (nowText === readText) return trimmed;
	if (nowText.startsWith(readText)) return trimmed + nowText.slice(readText.length);
	return retrim(nowText);
}
