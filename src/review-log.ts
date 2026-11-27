// One JSON line per rating, appended to review-log.jsonl in the plugin folder.
// Kept out of data.json so that file stays small; the FSRS optimizer reads it.
import type { RecordKey } from "./parser";
import { isRecordKey } from "./records";
import type { FsrsState, Grade } from "./schedule";

export const REVIEW_LOG_FILE = "review-log.jsonl";

/** k = record key, t = epoch ms, r = rating 1–4 (Again..Easy), s = FSRS state before (0 = new). */
export type LogEntry = { k: RecordKey; t: number; r: 1 | 2 | 3 | 4; s: FsrsState };

const RATING: Record<Grade, LogEntry["r"]> = { again: 1, hard: 2, good: 3, easy: 4 };

export function logEntry(args: { key: RecordKey; at: number; grade: Grade; before: FsrsState }): LogEntry {
	return { k: args.key, t: args.at, r: RATING[args.grade], s: args.before };
}

export function logLine(entry: LogEntry): string {
	return `${JSON.stringify(entry)}\n`;
}

/** If `text` ends with `line`, returns the prefix; otherwise null. Accepts a missing final newline on either side. */
export function withoutLastLine(text: string, line: string): string | null {
	const suffix = line.endsWith("\n") ? line : `${line}\n`;
	if (text.endsWith(suffix)) return text.slice(0, -suffix.length);
	const trimmed = suffix.replace(/\n$/, "");
	if (trimmed !== "" && text.endsWith(trimmed)) return text.slice(0, -trimmed.length);
	return null;
}

const GRADE_NUMBERS: readonly number[] = [1, 2, 3, 4];

function isLogEntry(v: unknown): v is LogEntry {
	if (typeof v !== "object" || v === null) return false;
	const e = v as Record<string, unknown>;
	return (
		typeof e.k === "string" &&
		isRecordKey(e.k) &&
		typeof e.t === "number" &&
		Number.isFinite(e.t) &&
		typeof e.r === "number" &&
		GRADE_NUMBERS.includes(e.r) &&
		typeof e.s === "number" &&
		Number.isInteger(e.s) &&
		e.s >= 0 &&
		e.s <= 3
	);
}

/** Reads review-log.jsonl. A line that is not a valid entry is counted in `skipped`, never thrown over. */
export function parseReviewLog(text: string): { entries: LogEntry[]; skipped: number } {
	const entries: LogEntry[] = [];
	let skipped = 0;
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		try {
			const value: unknown = JSON.parse(trimmed);
			if (isLogEntry(value)) entries.push({ k: value.k, t: value.t, r: value.r, s: value.s });
			else skipped++;
		} catch {
			skipped++;
		}
	}
	return { entries, skipped };
}

/** Lines that are not blank: the size of the log, counted without parsing each one. */
export function countEntries(text: string): number {
	let n = 0;
	for (const line of text.split("\n")) if (line.trim() !== "") n++;
	return n;
}

export type TrainingCsv = {
	/** Header plus one row per rating, in the column order the optimizer reads. */
	csv: string;
	/** Valid log entries read. */
	logEntries: number;
	/** Cards that go to training. */
	cards: number;
	/** Cards left out because their first logged rating was not on a new card. */
	droppedCards: number;
};

const CSV_HEADER = "card_id,review_time,review_rating,review_duration,review_state";

/**
 * Review-log entries as the optimizer's CSV. Grouped per card key and ordered
 * by time. A card whose first logged rating was not made on a new card (state
 * 0) is left out: its start of history is missing, so FSRS cannot train on it.
 * Card ids are replaced by counters, so a key with a comma or quote cannot
 * break a row. review_duration is 0: it is not recorded and FSRS-6 ignores it.
 * Elapsed days are not computed here; the optimizer derives them from the times
 * and the local midnight.
 */
export function trainingCsv(entries: readonly LogEntry[]): TrainingCsv {
	const byCard = new Map<string, LogEntry[]>();
	for (const entry of entries) {
		const list = byCard.get(entry.k);
		if (list) list.push(entry);
		else byCard.set(entry.k, [entry]);
	}
	const rows: string[] = [CSV_HEADER];
	let cards = 0;
	let droppedCards = 0;
	for (const list of byCard.values()) {
		const ordered = list.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t || a.i - b.i).map((x) => x.e);
		if (ordered[0]?.s !== 0) {
			droppedCards++;
			continue;
		}
		const id = `c${cards++}`;
		for (const e of ordered) rows.push(`${id},${e.t},${e.r},0,${e.s}`);
	}
	return { csv: rows.join("\n") + "\n", logEntries: entries.length, cards, droppedCards };
}
