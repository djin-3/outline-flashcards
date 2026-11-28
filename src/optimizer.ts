// Automatic FSRS-6 weight training from review-log.jsonl. No Obsidian imports:
// the wasm bytes come in through `readWasm`, so the plugin passes
// readEmbeddedWasm (the copy inside main.js) and tests pass fs.
//
// The engine is the single-thread WASI build of the FSRS optimizer
// (@open-spaced-repetition/binding-wasm32-wasip1, MIT). Its 1.4 MB wasm is
// embedded in main.js, but decoded, compiled and started only when a check
// runs, and released again afterwards. The JS loader is imported lazily too,
// so plugin startup does not touch either.
import { type FoldScore, type Judgement, MAX_ENTRIES, MAX_ITEMS, foldRanges, judge } from "./auto-optimize";
import type { Messages } from "./i18n";
import { capReviewLog } from "./log-trim";
import { FSRS6_WEIGHT_COUNT, FSRS_MODEL, MIN_ITEMS } from "./fsrs-params";
import { parseReviewLog, trainingCsv } from "./review-log";
import { DEFAULT_WEIGHTS, isDefaultWeights } from "./schedule";

/** The wasm declares 983 pages (61 MiB) as its minimum; 1024 is the loader's own default. */
const INITIAL_PAGES = 1024;
/** Cap the growth at 128 MiB instead of the loader's 4 GiB reservation. Measured: 110k items use about 100 MiB. */
const MAX_PAGES = 2048;
/** FSRS-6 relearning has one step (10m) in the scheduler. */
const RELEARNING_STEPS = 1;

/** Where a failure happened, so the red console line says which step broke. */
export type Stage = "log" | "other" | "read" | "compile" | "load" | "instantiate" | "convert" | "train" | "evaluate";

export class OptimizerError extends Error {
	/** The underlying message alone, for the window. */
	readonly reason: string;
	constructor(
		readonly stage: Stage,
		readonly cause: unknown,
	) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		super(`optimizer failed at ${stage}: ${reason}`);
		this.name = "OptimizerError";
		this.reason = reason;
	}
}

export type LogStats = {
	/** Valid entries read from the log. */
	logEntries: number;
	/** Lines that were not valid entries and were skipped. */
	badLines: number;
	/** Cards that go to training. */
	cards: number;
	/** Cards left out because their first logged rating was not on a new card. */
	droppedCards: number;
};

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Reads, compiles and starts the wasm, runs `use`, then releases it. Each step tags its own failure. */
async function withBinding<T>(readWasm: () => Promise<ArrayBuffer>, m: Messages, use: (stage: (s: Stage) => void, binding: Binding) => T | Promise<T>): Promise<T> {
	let stage: Stage = "read";
	const at = (s: Stage) => void (stage = s);
	let instance: { dispose(): Promise<void> } | null = null;
	try {
		const bytes = await readWasm();
		const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
		if (bytes.byteLength < 1024 || head[0] !== 0x00 || head[1] !== 0x61 || head[2] !== 0x73 || head[3] !== 0x6d) {
			const hex = Array.from(head, (b) => b.toString(16).padStart(2, "0")).join(" ");
			throw new Error(m.notWasm(bytes.byteLength, hex));
		}
		at("compile");
		const module = await WebAssembly.compile(bytes);
		at("load");
		const glue = await import("../node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasip1-deferred.js");
		at("instantiate");
		const created = await glue.createInstance(module, { initialMemoryPages: INITIAL_PAGES, maximumMemoryPages: MAX_PAGES });
		instance = created;
		return await use(at, created.exports);
	} catch (error) {
		throw error instanceof OptimizerError ? error : new OptimizerError(stage, error);
	} finally {
		try {
			await instance?.dispose();
		} catch (error) {
			console.error("Outline Flashcards: could not release the optimizer wasm", error);
		}
	}
}

type Binding = import("../node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasip1-deferred.js").WasiBinding;

type Item = InstanceType<Binding["FSRSBindingItem"]>;

export type AutoResult =
	| { kind: "no-data"; log: LogStats }
	/** Too few usable reviews to judge anything. The defaults stay. */
	| { kind: "too-few"; log: LogStats; items: number }
	/** `weights` is set only when the judgement is to adopt: trained again on all items. */
	| { kind: "judged"; log: LogStats; items: number; judgement: Judgement; weights: number[] | null };

export type AutoInput = {
	logText: string;
	readWasm: () => Promise<ArrayBuffer>;
	/** Texts for the one failure that reaches the settings screen. */
	messages: Messages;
	/** IANA name (Asia/Tokyo). Used for local midnight; falls back to `offsetMinutes` if the name is unknown. */
	timeZone: string;
	/** Fixed offset east of UTC, in minutes (JST = 540). */
	offsetMinutes: number;
	/** The weights in use now; null means the defaults. */
	current: readonly number[] | null;
	/** Called between the heavy steps so the UI can paint. */
	yieldToUi?: () => Promise<void>;
};

const OPTIONS = { modelVersion: FSRS_MODEL, enableShortTerm: true, numRelearningSteps: RELEARNING_STEPS } as const;

async function train(binding: Binding, items: Item[]): Promise<number[]> {
	const raw = await binding.computeParameters(items, OPTIONS);
	if (raw.length !== FSRS6_WEIGHT_COUNT || !raw.every((w) => Number.isFinite(w))) {
		throw new Error(`unexpected result: ${raw.length} numbers`);
	}
	return raw;
}

/**
 * The engine's own log loss of `weights` on `items` (it drops outlier items and
 * weights newer ones more; the same for every weight set on the same items).
 * Null when it says there is not enough data in this block, which happens
 * to small blocks: that block is left out of the comparison.
 */
function logLoss(binding: Binding, weights: readonly number[], items: Item[]): number | null {
	let loss: number;
	try {
		loss = new binding.FSRSBinding([...weights]).evaluate(items).logLoss;
	} catch (error) {
		if (/NotEnoughData/.test(error instanceof Error ? error.message : String(error))) return null;
		throw error;
	}
	if (!Number.isFinite(loss)) throw new Error(`log loss is ${loss}`);
	return loss;
}

/**
 * One automatic check. The review log becomes time-ordered training items. The
 * last half of them are cut into time-ordered test blocks; for each block,
 * weights are trained on the items before it only and compared with the weights
 * in use and with the defaults on that block. If they win (see `judge`), the
 * weights are trained again on every item and returned for adoption.
 *
 * Throws OptimizerError when the engine cannot load or fails. `no-data` and
 * `too-few` are the normal "nothing to learn from yet" cases.
 */
export async function autoOptimize(input: AutoInput): Promise<AutoResult> {
	const { entries, skipped } = parseReviewLog(input.logText);
	// A log far past the cap (a failed trim) must not run the wasm out of memory.
	const csv = trainingCsv(capReviewLog(entries, MAX_ENTRIES).keep);
	const log: LogStats = { logEntries: csv.logEntries, badLines: skipped, cards: csv.cards, droppedCards: csv.droppedCards };
	if (csv.cards === 0) return { kind: "no-data", log };

	const bytes = new TextEncoder().encode(csv.csv);
	const pause = input.yieldToUi ?? (() => Promise.resolve());
	return withBinding(input.readWasm, input.messages, async (at, binding) => {
		at("convert");
		// nextDayStartsAt 0: the scheduler counts days from local midnight.
		let all: Item[];
		try {
			all = binding.convertCsvToFsrsItems(bytes, 0, input.timeZone, FSRS_MODEL);
		} catch (error) {
			if (!/time ?zone/i.test(error instanceof Error ? error.message : String(error))) throw error;
			all = binding.convertCsvToFsrsItems(bytes, 0, input.offsetMinutes, FSRS_MODEL);
		}
		// Items come back ordered by the time of the rating they predict, so the newest are last.
		const items = all.length > MAX_ITEMS ? all.slice(-MAX_ITEMS) : all;
		if (items.length === 0) return { kind: "no-data", log } as const;
		const folds = foldRanges(items.length, MIN_ITEMS);
		if (folds === null) return { kind: "too-few", log, items: items.length } as const;

		const inUse = input.current ?? DEFAULT_WEIGHTS;
		const scores: FoldScore[] = [];
		for (const fold of folds) {
			await pause();
			at("train");
			const candidate = await train(binding, items.slice(0, fold.trainEnd));
			at("evaluate");
			const test = items.slice(fold.trainEnd, fold.testEnd);
			const score = { items: test.length, candidate: logLoss(binding, candidate, test), current: logLoss(binding, inUse, test), defaults: logLoss(binding, DEFAULT_WEIGHTS, test) };
			if (score.candidate !== null && score.current !== null && score.defaults !== null) scores.push({ ...score, candidate: score.candidate, current: score.current, defaults: score.defaults });
		}
		if (scores.length === 0) return { kind: "too-few", log, items: items.length } as const;
		const judgement = judge(scores);
		if (!judgement.adopt) return { kind: "judged", log, items: items.length, judgement, weights: null } as const;
		await pause();
		at("train");
		const refit = await train(binding, items);
		// Trained on everything, it can still come out as the defaults (too little signal): then there is nothing to adopt.
		const weights = isDefaultWeights(refit) ? null : refit.map(round4);
		return { kind: "judged", log, items: items.length, judgement, weights } as const;
	});
}
