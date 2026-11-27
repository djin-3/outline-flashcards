// Saved FSRS weights and their undo slot. No Obsidian imports.
//
// The model version is saved with the weights so a later FSRS-7 set can sit
// beside FSRS-6 without being read as one. Today only FSRS-6 (21 numbers) is
// understood; anything else is dropped and the default weights are used.

export const FSRS_MODEL = "FSRS-6";
export const FSRS6_WEIGHT_COUNT = 21;

/** Fewest training items below which the optimizer returns the defaults (measured, about 70). */
export const MIN_ITEMS = 70;

export type FsrsParams = {
	model: typeof FSRS_MODEL;
	weights: number[];
	/** Epoch ms when these weights were trained. */
	at: number;
	/** Training items (reviews with an elapsed day) they were trained on. */
	items: number;
};

/**
 * What the last automatic check did, kept so the next check knows when to run
 * and so the settings tab can say what happened. `entries` is the size of the
 * review log then; `held` means the user stepped the weights back by hand.
 */
export type AutoRecord = {
	at: number;
	entries: number;
	outcome: "adopted" | "kept" | "too-few" | "failed" | "held";
	/** One short sentence in Japanese. */
	detail: string;
};

/**
 * `current` null means the default weights. `previous` is what one step back
 * restores. `auto` is the last automatic check, or null if none has run.
 */
export type FsrsSaved = { current: FsrsParams | null; previous: FsrsParams | null; auto: AutoRecord | null };

export const NO_PARAMS: FsrsSaved = { current: null, previous: null, auto: null };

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

const OUTCOMES: readonly string[] = ["adopted", "kept", "too-few", "failed", "held"];

export function parseAutoRecord(value: unknown): AutoRecord | null {
	if (!isRecord(value)) return null;
	const { at, entries, outcome, detail } = value;
	if (typeof at !== "number" || !Number.isFinite(at)) return null;
	if (typeof entries !== "number" || !Number.isFinite(entries) || entries < 0) return null;
	if (typeof outcome !== "string" || !OUTCOMES.includes(outcome)) return null;
	return { at, entries, outcome: outcome as AutoRecord["outcome"], detail: typeof detail === "string" ? detail.slice(0, 300) : "" };
}

export function parseFsrsSaved(value: unknown): FsrsSaved {
	if (!isRecord(value)) return { current: null, previous: null, auto: null };
	return { current: parseFsrsParams(value.current), previous: parseFsrsParams(value.previous), auto: parseAutoRecord(value.auto) };
}

/** Uses `next` from now on (null = defaults). What was in use becomes `previous`. The last check is kept. */
export function applyParams(saved: FsrsSaved, next: FsrsParams | null): FsrsSaved {
	return { ...saved, current: next, previous: saved.current };
}

/** Swaps `current` and `previous`, so doing it twice returns to where it started. */
export function swapParams(saved: FsrsSaved): FsrsSaved {
	return { ...saved, current: saved.previous, previous: saved.current };
}

/** Records an automatic check (or a manual step back) as the latest one. */
export function withAuto(saved: FsrsSaved, auto: AutoRecord): FsrsSaved {
	return { ...saved, auto };
}

/** One line for the settings tab: which weights are in use. `date` formats epoch ms as a local day. */
export function describeParams(params: FsrsParams | null, date: (ms: number) => string): string {
	if (params === null) return "既定の係数を使っています。";
	return `最適化した係数（${params.model}）を使っています。${date(params.at)} に、学習に使った復習 ${params.items} 件から計算しました。`;
}

/** The second settings line: what the last automatic check did, or why none has run yet. */
export function describeAuto(auto: AutoRecord | null, enabled: boolean, date: (ms: number) => string): string {
	if (!enabled) return "自動の最適化はオフです。";
	if (auto === null) return "まだ確認していません。復習が 100 件たまったあと、復習を終えてしばらくすると自動で確認します。";
	return `最後の確認は ${date(auto.at)}。${auto.detail}`;
}
