// One JSON line per rating, appended to review-log.jsonl in the plugin folder.
// Kept out of data.json so that file stays small; meant for a later optimizer.
import type { RecordKey } from "./parser";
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
