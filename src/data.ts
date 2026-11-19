// Plugin data shape and its parse from data.json (the only boundary for saved state).
import type { CardId } from "./parser";
import type { ReviewState } from "./schedule";

export type Settings = { newPerDay: number };

export type PluginData = {
	settings: Settings;
	states: Record<CardId, ReviewState>;
	/** New cards introduced on `day` (local YYYY-MM-DD). */
	newToday: { day: string; count: number };
};

export const DEFAULT_SETTINGS: Settings = { newPerDay: 20 };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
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
	const states: Record<CardId, ReviewState> = {};
	if (isRecord(data.states)) {
		for (const [id, value] of Object.entries(data.states)) {
			const state = parseState(value);
			// Keys were written by this plugin from CardId values.
			if (state) states[id as CardId] = state;
		}
	}
	const newToday = isRecord(data.newToday) ? data.newToday : {};
	return {
		settings: { newPerDay: newPerDay !== null && newPerDay >= 0 ? Math.floor(newPerDay) : DEFAULT_SETTINGS.newPerDay },
		states,
		newToday: {
			day: typeof newToday.day === "string" ? newToday.day : "",
			count: num(newToday.count) ?? 0,
		},
	};
}
