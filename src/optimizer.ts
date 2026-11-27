// FSRS-6 weight training from review-log.jsonl. No Obsidian imports: the wasm
// bytes come in through `readWasm`, so the plugin passes vault.adapter.readBinary
// and tests pass fs.
//
// The training engine is the single-thread WASI build of the FSRS optimizer
// (@open-spaced-repetition/binding-wasm32-wasip1, MIT). Its 1.4 MB wasm is NOT
// in main.js: it is a separate file in the plugin folder, read and compiled only
// when the button is pressed, and released again afterwards. The JS loader is
// imported lazily too, so plugin startup does not touch it.
import { FSRS6_WEIGHT_COUNT, FSRS_MODEL } from "./fsrs-params";
import { parseReviewLog, trainingCsv } from "./review-log";
import { isDefaultWeights } from "./schedule";

export const WASM_FILE = "fsrs-binding.wasm32-wasip1.wasm";

/** The wasm declares 983 pages (61 MiB) as its minimum; 1024 is the loader's own default. */
const INITIAL_PAGES = 1024;
/** Cap the growth at 128 MiB instead of the loader's 4 GiB reservation. Measured: 110k items use about 100 MiB. */
const MAX_PAGES = 2048;
/** FSRS-6 relearning has one step (10m) in the scheduler. */
const RELEARNING_STEPS = 1;

/** Where a failure happened, so the red console line says which step broke. */
export type Stage = "log" | "other" | "read" | "compile" | "load" | "instantiate" | "convert" | "train";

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

export type OptimizeResult =
	| { kind: "no-data"; log: LogStats }
	/** The optimizer gave the default weights back: too few items to train. */
	| { kind: "skipped"; log: LogStats; items: number }
	| { kind: "trained"; log: LogStats; items: number; weights: number[] };

export type OptimizeInput = {
	logText: string;
	readWasm: () => Promise<ArrayBuffer>;
	/** IANA name (Asia/Tokyo). Used for local midnight; falls back to `offsetMinutes` if the name is unknown. */
	timeZone: string;
	/** Fixed offset east of UTC, in minutes (JST = 540). */
	offsetMinutes: number;
};

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Reads, compiles and starts the wasm, runs `use`, then releases it. Each step tags its own failure. */
async function withBinding<T>(readWasm: () => Promise<ArrayBuffer>, use: (stage: (s: Stage) => void, binding: Binding) => T | Promise<T>): Promise<T> {
	let stage: Stage = "read";
	const at = (s: Stage) => void (stage = s);
	let instance: { dispose(): Promise<void> } | null = null;
	try {
		const bytes = await readWasm();
		const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
		if (bytes.byteLength < 1024 || head[0] !== 0x00 || head[1] !== 0x61 || head[2] !== 0x73 || head[3] !== 0x6d) {
			const hex = Array.from(head, (b) => b.toString(16).padStart(2, "0")).join(" ");
			throw new Error(`${WASM_FILE} は wasm ファイルではありません（${bytes.byteLength} バイト、先頭 ${hex || "なし"}）。同期が途中の可能性があります`);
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

/**
 * Trains FSRS-6 weights from the review log. Throws OptimizerError when the
 * engine cannot load or fails; returns `no-data` / `skipped` for the normal
 * "nothing to learn from" cases so the caller can say so plainly.
 */
export async function optimize(input: OptimizeInput): Promise<OptimizeResult> {
	const { entries, skipped } = parseReviewLog(input.logText);
	const csv = trainingCsv(entries);
	const log: LogStats = { logEntries: csv.logEntries, badLines: skipped, cards: csv.cards, droppedCards: csv.droppedCards };
	if (csv.cards === 0) return { kind: "no-data", log };

	const bytes = new TextEncoder().encode(csv.csv);
	return withBinding(input.readWasm, async (at, binding) => {
		at("convert");
		// nextDayStartsAt 0: the scheduler counts days from local midnight.
		let items;
		try {
			items = binding.convertCsvToFsrsItems(bytes, 0, input.timeZone, FSRS_MODEL);
		} catch (error) {
			if (!/time ?zone/i.test(error instanceof Error ? error.message : String(error))) throw error;
			items = binding.convertCsvToFsrsItems(bytes, 0, input.offsetMinutes, FSRS_MODEL);
		}
		if (items.length === 0) return { kind: "no-data", log } as const;
		at("train");
		const raw = await binding.computeParameters(items, { modelVersion: FSRS_MODEL, enableShortTerm: true, numRelearningSteps: RELEARNING_STEPS });
		if (raw.length !== FSRS6_WEIGHT_COUNT || !raw.every((w) => Number.isFinite(w))) {
			throw new Error(`unexpected result: ${raw.length} numbers`);
		}
		if (isDefaultWeights(raw)) return { kind: "skipped", log, items: items.length } as const;
		return { kind: "trained", log, items: items.length, weights: raw.map(round4) } as const;
	});
}
