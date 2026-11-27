// Saved FSRS weights and their undo slot. No Obsidian imports.
//
// The model version is saved with the weights so a later FSRS-7 set can sit
// beside FSRS-6 without being read as one. Today only FSRS-6 (21 numbers) is
// understood; anything else is dropped and the default weights are used.

export const FSRS_MODEL = "FSRS-6";
export const FSRS6_WEIGHT_COUNT = 21;

/** Fewest training items below which the optimizer returns the defaults (measured, about 70). */
export const MIN_ITEMS = 70;
/** Below this many items the result is likely to be skewed, so the user is warned. */
export const RECOMMENDED_ITEMS = 400;

export type FsrsParams = {
	model: typeof FSRS_MODEL;
	weights: number[];
	/** Epoch ms when these weights were trained. */
	at: number;
	/** Training items (reviews with an elapsed day) they were trained on. */
	items: number;
};

/** `current` null means the default weights. `previous` is what one step back restores. */
export type FsrsSaved = { current: FsrsParams | null; previous: FsrsParams | null };

export const NO_PARAMS: FsrsSaved = { current: null, previous: null };

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseFsrsParams(value: unknown): FsrsParams | null {
	if (!isRecord(value) || value.model !== FSRS_MODEL) return null;
	const { weights, at, items } = value;
	if (!Array.isArray(weights) || weights.length !== FSRS6_WEIGHT_COUNT) return null;
	if (!weights.every((w): w is number => typeof w === "number" && Number.isFinite(w))) return null;
	return {
		model: FSRS_MODEL,
		weights: [...weights],
		at: typeof at === "number" && Number.isFinite(at) ? at : 0,
		items: typeof items === "number" && Number.isFinite(items) ? items : 0,
	};
}

export function parseFsrsSaved(value: unknown): FsrsSaved {
	if (!isRecord(value)) return { current: null, previous: null };
	return { current: parseFsrsParams(value.current), previous: parseFsrsParams(value.previous) };
}

/** Uses `next` from now on (null = defaults). What was in use becomes `previous`. */
export function applyParams(saved: FsrsSaved, next: FsrsParams | null): FsrsSaved {
	return { current: next, previous: saved.current };
}

/** Swaps `current` and `previous`, so doing it twice returns to where it started. */
export function swapParams(saved: FsrsSaved): FsrsSaved {
	return { current: saved.previous, previous: saved.current };
}

/** One line for the settings tab: which weights are in use. `date` formats epoch ms as a local day. */
export function describeParams(params: FsrsParams | null, date: (ms: number) => string): string {
	if (params === null) return "既定の係数を使っています。";
	return `最適化した係数（${params.model}）を使っています。${date(params.at)} に、学習に使った復習 ${params.items} 件から計算しました。`;
}
