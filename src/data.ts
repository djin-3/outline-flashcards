// Plugin data shape and its parse from data.json (the only boundary for saved state).
import { parseFolderList, parseTagList, type NoteFilter } from "./filter";
import { DEFAULT_MARKER } from "./parser";
import { type States, isRecordKey } from "./records";
import type { ReviewState } from "./schedule";

export type Settings = NoteFilter & { newPerDay: number; marker: string };

/**
 * 1 = 0.1–0.2 (no field; keys are legacy `path#hash`).
 * 2 = 0.3+ (keys are block ids, legacy keys until migrated).
 */
export const DATA_VERSION = 2;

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

function parseState(value: unknown): ReviewState | null {
	if (!isRecord(value)) return null;
	const due = num(value.due);
	const interval = num(value.interval);
	const ease = num(value.ease);
	const reps = num(value.reps);
	const lapses = num(value.lapses);
	if (due === null || interval === null || ease === null || reps === null || lapses === null) return null;
	return { due, interval, ease, reps, lapses };
}

/** Parses raw data.json; anything malformed falls back to defaults or is dropped. */
export function parseData(raw: unknown): PluginData {
	const data = isRecord(raw) ? raw : {};
	const settings = isRecord(data.settings) ? data.settings : {};
	const newPerDay = num(settings.newPerDay);
	// Version 1 data has the same shape with only legacy keys, so one parse reads both.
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
