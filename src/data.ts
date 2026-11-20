// Plugin data shape and its parse from data.json (the only boundary for saved state).
import { parseFolderList, parseTagList, type NoteFilter } from "./filter";
import { DEFAULT_MARKER } from "./parser";
import { type States, isRecordKey } from "./records";
import { type ReviewState, fromSm2, parseFsrsState } from "./schedule";

export type Settings = NoteFilter & { newPerDay: number; marker: string };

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
};

export const DEFAULT_SETTINGS: Settings = { newPerDay: 20, marker: DEFAULT_MARKER, tags: [], excludedFolders: [] };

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
			marker: typeof settings.marker === "string" && isValidMarker(settings.marker) ? settings.marker : DEFAULT_MARKER,
			tags: parseTagList(strings(settings.tags).join(",")),
			excludedFolders: parseFolderList(strings(settings.excludedFolders).join("\n")),
		},
		states,
		newToday: {
			day: typeof newToday.day === "string" ? newToday.day : "",
			count: num(newToday.count) ?? 0,
		},
	};
}
