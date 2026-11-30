// Plugin data shape and its parse from data.json (the only boundary for saved state).
import { parseFolderList, parseTagList, type NoteFilter } from "./filter";
import { type FsrsSaved, parseFsrsSaved } from "./fsrs-params";
import { DEFAULT_EXCLUDE, DEFAULT_MARKER, DEFAULT_SEPARATOR, DEFAULT_STOP, type Syntax } from "./parser";
import { type States, isRecordKey } from "./records";
import { EMPTY_GRADE_NAMES, type Grade, type ReviewState, fromSm2, parseFsrsState } from "./schedule";

export type Settings = NoteFilter & {
	newPerDay: number;
	/** When true, shuffle due and new cards together at session start. */
	randomOrder: boolean;
	/** When true (the default), the FSRS weights are re-fitted on their own now and then. */
	autoOptimize: boolean;
	marker: string;
	/** Multi-line cards: whole-line separator and stop strings, plus aliases (e.g. `%% flash card %%`). */
	separator: string;
	stop: string;
	/** Prefix that hides a child item (and its descendants) from a parent's answer. Empty disables. */
	exclude: string;
	/** When true, a same-line answer is shown alone, without its direct child items. Off by default. */
	hideChildrenUnderInlineAnswer: boolean;
	/** Custom rating-button labels. An empty string means the language default. */
	gradeNames: Record<Grade, string>;
};

/**
 * 1 = 0.1–0.2 (no field; keys are legacy `path#hash`).
 * 2 = 0.3–0.5 (keys are block ids, legacy keys until migrated; SM-2 states).
 * 3 = 0.6+ (FSRS states).
 */
export const DATA_VERSION = 3;

export type PluginData = {
	version: typeof DATA_VERSION;
	settings: Settings;
	states: States;
	/** New cards introduced on `day` (local YYYY-MM-DD). */
	newToday: { day: string; count: number };
	/** Deck picker: lowercase tag paths that are expanded. Closed when absent. */
	expandedDecks: string[];
	/** Optimized FSRS weights (own key, separate from settings and states). Defaults when empty. */
	fsrs: FsrsSaved;
	/** Epoch ms of the last log trim (review-log.jsonl and error-log.jsonl); 0 = never. */
	logsTrimmedAt: number;
};

export const DEFAULT_SETTINGS: Settings = {
	newPerDay: 20,
	randomOrder: false,
	autoOptimize: true,
	marker: DEFAULT_MARKER,
	separator: DEFAULT_SEPARATOR,
	stop: DEFAULT_STOP,
	exclude: DEFAULT_EXCLUDE,
	hideChildrenUnderInlineAnswer: false,
	tags: [],
	excludedFolders: [],
	excludedTags: [],
	gradeNames: { ...EMPTY_GRADE_NAMES },
};

/** The parser's view of the settings. A string set as both separator and stop counts as separator only. */
export function syntaxOf(settings: Settings): Syntax {
	return { marker: settings.marker, separator: settings.separator, stop: settings.stop, exclude: settings.exclude, hideChildrenUnderInlineAnswer: settings.hideChildrenUnderInlineAnswer };
}

/** A marker is any non-empty text without whitespace. */
export function isValidMarker(text: string): boolean {
	return text !== "" && !/\s/.test(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Lowercase tag paths without #, for the deck picker's expanded set. */
function parseExpandedDecks(value: unknown): string[] {
	return [...new Set(strings(value).map((t) => t.replace(/^#+/, "").trim().toLowerCase()).filter((t) => t !== ""))];
}

/** A v3 FSRS state, or an SM-2 state (v1/v2) converted to FSRS. */
function parseState(value: unknown): ReviewState | null {
	if (!isRecord(value)) return null;
	if ("stability" in value) return parseFsrsState(value);
	const due = num(value.due);
	const interval = num(value.interval);
	const ease = num(value.ease);
	const reps = num(value.reps);
	const lapses = num(value.lapses);
	if (due === null || interval === null || ease === null || reps === null || lapses === null) return null;
	return fromSm2({ due, interval, ease, reps, lapses });
}

function lineSetting(value: unknown, fallback: string): string {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

/** Custom labels only. Missing, non-string, or whitespace becomes empty, never an i18n default. */
function parseGradeNames(value: unknown): Record<Grade, string> {
	const raw = isRecord(value) ? value : {};
	const one = (v: unknown) => (typeof v === "string" ? v.trim() : "");
	return { again: one(raw.again), hard: one(raw.hard), good: one(raw.good), easy: one(raw.easy) };
}

/** Parses raw data.json; anything malformed falls back to defaults or is dropped. */
export function parseData(raw: unknown): PluginData {
	const data = isRecord(raw) ? raw : {};
	const settings = isRecord(data.settings) ? data.settings : {};
	const newPerDay = num(settings.newPerDay);
	// Versions are told apart per state by shape, so v1, v2 and v3 share one parse.
	const states: States = {};
	if (isRecord(data.states)) {
		for (const [key, value] of Object.entries(data.states)) {
			const state = parseState(value);
			if (state && isRecordKey(key)) states[key] = state;
		}
	}
	const newToday = isRecord(data.newToday) ? data.newToday : {};
	return {
		version: DATA_VERSION,
		settings: {
			newPerDay: newPerDay !== null && newPerDay >= 0 ? Math.floor(newPerDay) : DEFAULT_SETTINGS.newPerDay,
			randomOrder: settings.randomOrder === true,
			autoOptimize: settings.autoOptimize !== false,
			marker: typeof settings.marker === "string" && isValidMarker(settings.marker) ? settings.marker : DEFAULT_MARKER,
			separator: lineSetting(settings.separator, DEFAULT_SEPARATOR),
			stop: lineSetting(settings.stop, DEFAULT_STOP),
			exclude: typeof settings.exclude === "string" ? settings.exclude.trim() : DEFAULT_EXCLUDE,
			hideChildrenUnderInlineAnswer: settings.hideChildrenUnderInlineAnswer === true,
			tags: parseTagList(strings(settings.tags).join(",")),
			excludedFolders: parseFolderList(strings(settings.excludedFolders).join("\n")),
			excludedTags: parseTagList(strings(settings.excludedTags).join(",")),
			gradeNames: parseGradeNames(settings.gradeNames),
		},
		states,
		newToday: {
			day: typeof newToday.day === "string" ? newToday.day : "",
			count: num(newToday.count) ?? 0,
		},
		expandedDecks: parseExpandedDecks(data.expandedDecks),
		fsrs: parseFsrsSaved(data.fsrs),
		logsTrimmedAt: Math.max(0, num(data.logsTrimmedAt) ?? 0),
	};
}
