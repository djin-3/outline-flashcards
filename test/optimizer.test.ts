import { readFileSync } from "node:fs";
import { JA } from "../src/i18n";
import { describe, expect, it } from "vitest";
import { type AutoInput, OptimizerError, autoOptimize } from "../src/optimizer";
import { type LogEntry, logLine } from "../src/review-log";
import { DEFAULT_WEIGHTS, review, fromSm2 } from "../src/schedule";
import { simulate } from "./sim";

const WASM_PATH = "node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasm32-wasip1.wasm";
const wasm = readFileSync(WASM_PATH);
/** What vault.adapter.readBinary gives: a standalone ArrayBuffer. */
const readWasm = async () => wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;

const DAY = 86_400_000;
/** 2026-11-10 23:50 in Japan (UTC+9), as epoch ms. */
const JST_2350 = Date.UTC(2026, 10, 10, 14, 50);
const at = (offsetMs: number) => JST_2350 + offsetMs;
const MIN = 60_000;

const START = new Date(2026, 0, 1).getTime();
const lines = (entries: LogEntry[]) => entries.map(logLine).join("");
const entry = (k: string, t: number, r: 1 | 2 | 3 | 4, s: 0 | 1 | 2 | 3): LogEntry => ({ k: k as LogEntry["k"], t, r, s });

function input(entries: LogEntry[], extra: Partial<AutoInput> = {}): AutoInput {
	return { logText: lines(entries), readWasm, messages: JA, timeZone: "Asia/Tokyo", offsetMinutes: 540, current: null, ...extra };
}

/** Deterministic fake history: each card is new, then learning, then reviews at growing gaps. */
function history(cards: number, seed = 7): LogEntry[] {
	let x = seed;
	const rnd = () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296;
	const out: LogEntry[] = [];
	for (let c = 0; c < cards; c++) {
		let t = at(Math.floor(rnd() * 40) * DAY);
		const reviews = 3 + Math.floor(rnd() * 5);
		for (let i = 0; i < reviews; i++) {
			const r = rnd() < 0.15 ? 1 : rnd() < 0.5 ? 3 : rnd() < 0.8 ? 4 : 2;
			out.push(entry(`card${c}`, t, r, i === 0 ? 0 : i === 1 ? 1 : 2));
			t += Math.max(1, Math.round(1.7 ** i * (0.7 + rnd() * 0.6))) * DAY;
		}
	}
	return out;
}

describe("autoOptimize: what counts as a training item (elapsed days from the local midnight)", () => {
	it("counts a pair across local midnight as one day, and a same-day pair as none", () => {
		const entries = [
			// 23:50 then 00:10 next day: 20 minutes apart, but a different day -> one item
			entry("across", at(0), 3, 0),
			entry("across", at(20 * MIN), 3, 1),
			// 23:50 on the 11th, 23:55 on the 11th: same day -> no item
			entry("same", at(DAY), 3, 0),
			entry("same", at(DAY + 5 * MIN), 3, 1),
		];
		return autoOptimize(input(entries)).then((r) => {
			expect(r.kind).toBe("too-few");
			if (r.kind === "too-few") expect(r.items).toBe(1);
		});
	});

	it("reads the same boundary from a fixed offset when the zone name is unknown", async () => {
		const entries = [entry("across", at(0), 3, 0), entry("across", at(20 * MIN), 3, 1)];
		const r = await autoOptimize(input(entries, { timeZone: "Not/AZone", offsetMinutes: 540 }));
		expect(r.kind === "too-few" && r.items).toBe(1);
	});

	it("moves the boundary with the zone", async () => {
		const entries = [entry("across", at(0), 3, 0), entry("across", at(20 * MIN), 3, 1)];
		// In UTC the same two times are 14:50 and 15:10 on one day.
		const r = await autoOptimize(input(entries, { timeZone: "UTC", offsetMinutes: 0 }));
		expect(r.kind).toBe("no-data");
	});

	it("leaves out a card whose first logged rating was not on a new card, and reports it", async () => {
		const entries = [
			entry("midway", at(0), 3, 2),
			entry("midway", at(DAY), 3, 2),
			entry("fresh", at(0), 3, 0),
			entry("fresh", at(DAY), 3, 1),
		];
		const r = await autoOptimize(input(entries));
		expect(r.log).toMatchObject({ cards: 1, droppedCards: 1, logEntries: 4 });
		expect(r.kind === "too-few" && r.items).toBe(1);
	});
});

describe("autoOptimize: results", () => {
	it("returns no-data without touching the wasm when the log has nothing usable", async () => {
		let reads = 0;
		const counting = async () => (reads++, readWasm());
		expect((await autoOptimize(input([], { readWasm: counting }))).kind).toBe("no-data");
		expect((await autoOptimize({ ...input([]), logText: "not json\n{}\n", readWasm: counting })).log.badLines).toBe(2);
		expect(reads).toBe(0);
	});

	it("says too-few when there are too few items to judge anything", async () => {
		const r = await autoOptimize(input(history(15)));
		expect(r.kind).toBe("too-few");
		if (r.kind === "too-few") expect(r.items).toBeLessThan(200);
	});

	it("releases the wasm after a run", async () => {
		const glue = await import("../node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasip1-deferred.js");
		await autoOptimize(input(simulate({ truth: DEFAULT_WEIGHTS, days: 60, newPerDay: 10, seed: 1, start: START })));
		expect(glue.getDeferredRuntimeStats().liveInstances).toBe(0);
		await autoOptimize(input(history(15)));
		expect(glue.getDeferredRuntimeStats().liveInstances).toBe(0);
	});
});

describe("autoOptimize: failures name the step that broke", () => {
	const entries = history(5);
	const stageOf = async (readBad: () => Promise<ArrayBuffer>) => {
		const error = await autoOptimize(input(entries, { readWasm: readBad })).then(
			() => null,
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(OptimizerError);
		return error as OptimizerError;
	};

	it("read: the wasm file is missing", async () => {
		const e = await stageOf(async () => {
			throw new Error("ENOENT: no such file");
		});
		expect(e.stage).toBe("read");
		expect(e.message).toContain("ENOENT");
	});

	it("read: the file is not wasm at all (for example an HTML error page or a sync placeholder)", async () => {
		const e = await stageOf(async () => new TextEncoder().encode("<html>".padEnd(5000, " ")).buffer as ArrayBuffer);
		expect(e.stage).toBe("read");
		expect(e.message).toContain("wasm ファイルではありません");
	});

	it("read: an empty file", async () => {
		expect((await stageOf(async () => new ArrayBuffer(0))).stage).toBe("read");
	});

	it("compile: a file cut short in the middle (partly synced)", async () => {
		const full = await readWasm();
		expect((await stageOf(async () => full.slice(0, 200_000))).stage).toBe("compile");
	});

	it("compile: wasm header then garbage", async () => {
		const bad = new Uint8Array(4096).fill(7);
		bad.set([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
		expect((await stageOf(async () => bad.buffer as ArrayBuffer)).stage).toBe("compile");
	});

	it("keeps the original error as cause for the log", async () => {
		const original = new Error("boom");
		const e = await stageOf(async () => {
			throw original;
		});
		expect(e.cause).toBe(original);
	});
});

/** Weights a learner could really have: forgets sooner than the defaults and gains stability more slowly. */
const OTHER_WEIGHTS = DEFAULT_WEIGHTS.map((w, i) => ({ 4: 4, 8: 0.7, 9: 0.45, 10: 1.3, 15: 0.3, 20: 0.3 })[i] ?? w);


describe("autoOptimize: keeps new weights only when they predict later reviews better", () => {
	it("adopts weights, trained on every item, for a learner who differs from the defaults", async () => {
		const log = simulate({ truth: OTHER_WEIGHTS, days: 150, newPerDay: 10, seed: 11, start: START });
		const r = await autoOptimize(input(log));
		expect(r.kind).toBe("judged");
		if (r.kind !== "judged") return;
		expect(r.judgement).toMatchObject({ adopt: true, why: "better", baselineIs: "defaults", folds: 3 });
		expect(r.judgement.candidate).toBeLessThan(r.judgement.baseline * 0.99);
		expect(r.judgement.testItems).toBeGreaterThanOrEqual(100);
		expect(r.weights).toHaveLength(21);
		expect(r.weights?.every((w) => Number.isFinite(w) && Math.abs(w * 1e4 - Math.round(w * 1e4)) < 1e-6)).toBe(true);
		expect(r.weights).not.toEqual([...DEFAULT_WEIGHTS]);

		// The new weights change the next interval; the card record they are applied to is untouched.
		const now = new Date(2026, 10, 20, 12).getTime();
		const prev = fromSm2({ due: now, interval: 5, ease: 2.5, reps: 3, lapses: 0 });
		const before = structuredClone(prev);
		expect(review(prev, "good", now, r.weights ?? undefined).stability).not.toBe(review(prev, "good", now).stability);
		expect(prev).toEqual(before);
	});

	it("does not adopt anything for a learner who matches the defaults (training on the test block would make it look like a win)", async () => {
		// 75 days at 5 new cards a day: small enough that weights fitted to the whole log
		// beat the defaults on that same log, which is the trap the held-out blocks avoid.
		for (const seed of [12, 14, 16]) {
			const log = simulate({ truth: DEFAULT_WEIGHTS, days: 75, newPerDay: 5, seed, start: START });
			const r = await autoOptimize(input(log));
			expect(r.kind).toBe("judged");
			if (r.kind !== "judged") return;
			expect(r.judgement.adopt).toBe(false);
			expect(r.weights).toBeNull();
		}
	});

	it("compares with the weights in use, not only with the defaults", async () => {
		const log = simulate({ truth: OTHER_WEIGHTS, days: 150, newPerDay: 10, seed: 11, start: START });
		const first = await autoOptimize(input(log));
		if (first.kind !== "judged" || first.weights === null) throw new Error("setup: expected an adoption");
		// A second check on the same log, with those weights already in use: nothing more to gain.
		const again = await autoOptimize(input(log, { current: first.weights }));
		expect(again.kind === "judged" && again.judgement.adopt).toBe(false);
		expect(again.kind === "judged" && again.judgement.baselineIs).toBe("current");
	});

	it("is repeatable: the same log gives the same answer", async () => {
		const log = simulate({ truth: OTHER_WEIGHTS, days: 120, newPerDay: 8, seed: 5, start: START });
		expect(await autoOptimize(input(log))).toEqual(await autoOptimize(input(log)));
	});

	it("handles tens of thousands of reviews inside the 128 MiB memory cap", async () => {
		const log = simulate({ truth: OTHER_WEIGHTS, days: 200, newPerDay: 25, seed: 2, start: START });
		expect(log.length).toBeGreaterThan(20_000);
		const r = await autoOptimize(input(log));
		expect(r.kind).toBe("judged");
	}, 120_000);

	it("calls yieldToUi between the heavy steps", async () => {
		const log = simulate({ truth: OTHER_WEIGHTS, days: 100, newPerDay: 8, seed: 9, start: START });
		let calls = 0;
		await autoOptimize(input(log, { yieldToUi: async () => void calls++ }));
		expect(calls).toBeGreaterThanOrEqual(3);
	});
});
