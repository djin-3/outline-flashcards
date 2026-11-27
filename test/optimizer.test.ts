import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OptimizerError, optimize, type OptimizeInput } from "../src/optimizer";
import { type LogEntry, logLine } from "../src/review-log";
import { DEFAULT_WEIGHTS, fromSm2, review } from "../src/schedule";

const WASM_PATH = "node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasm32-wasip1.wasm";
const wasm = readFileSync(WASM_PATH);
/** What vault.adapter.readBinary gives: a standalone ArrayBuffer. */
const readWasm = async () => wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;

const DAY = 86_400_000;
/** 2026-11-10 23:50 in Japan (UTC+9), as epoch ms. */
const JST_2350 = Date.UTC(2026, 10, 10, 14, 50);
const at = (offsetMs: number) => JST_2350 + offsetMs;
const MIN = 60_000;

const lines = (entries: LogEntry[]) => entries.map(logLine).join("");
const entry = (k: string, t: number, r: 1 | 2 | 3 | 4, s: 0 | 1 | 2 | 3): LogEntry => ({ k: k as LogEntry["k"], t, r, s });

function input(entries: LogEntry[], extra: Partial<OptimizeInput> = {}): OptimizeInput {
	return { logText: lines(entries), readWasm, timeZone: "Asia/Tokyo", offsetMinutes: 540, ...extra };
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

describe("optimize: what counts as a training item (elapsed days from the local midnight)", () => {
	it("counts a pair across local midnight as one day, and a same-day pair as none", () => {
		const entries = [
			// 23:50 then 00:10 next day: 20 minutes apart, but a different day -> one item
			entry("across", at(0), 3, 0),
			entry("across", at(20 * MIN), 3, 1),
			// 23:50 on the 11th, 23:55 on the 11th: same day -> no item
			entry("same", at(DAY), 3, 0),
			entry("same", at(DAY + 5 * MIN), 3, 1),
		];
		return optimize(input(entries)).then((r) => {
			expect(r.kind).toBe("skipped");
			if (r.kind === "skipped") expect(r.items).toBe(1);
		});
	});

	it("reads the same boundary from a fixed offset when the zone name is unknown", async () => {
		const entries = [entry("across", at(0), 3, 0), entry("across", at(20 * MIN), 3, 1)];
		const r = await optimize(input(entries, { timeZone: "Not/AZone", offsetMinutes: 540 }));
		expect(r.kind === "skipped" && r.items).toBe(1);
	});

	it("moves the boundary with the zone", async () => {
		const entries = [entry("across", at(0), 3, 0), entry("across", at(20 * MIN), 3, 1)];
		// In UTC the same two times are 14:50 and 15:10 on one day.
		const r = await optimize(input(entries, { timeZone: "UTC", offsetMinutes: 0 }));
		expect(r.kind).toBe("no-data");
	});

	it("leaves out a card whose first logged rating was not on a new card, and reports it", async () => {
		const entries = [
			entry("midway", at(0), 3, 2),
			entry("midway", at(DAY), 3, 2),
			entry("fresh", at(0), 3, 0),
			entry("fresh", at(DAY), 3, 1),
		];
		const r = await optimize(input(entries));
		expect(r.log).toMatchObject({ cards: 1, droppedCards: 1, logEntries: 4 });
		expect(r.kind === "skipped" && r.items).toBe(1);
	});
});

describe("optimize: results", () => {
	it("returns no-data without touching the wasm when the log has nothing usable", async () => {
		let reads = 0;
		const counting = async () => (reads++, readWasm());
		expect((await optimize(input([], { readWasm: counting }))).kind).toBe("no-data");
		expect((await optimize({ ...input([]), logText: "not json\n{}\n", readWasm: counting })).log.badLines).toBe(2);
		expect(reads).toBe(0);
	});

	it("says skipped when there are too few items and the optimizer hands the defaults back", async () => {
		const r = await optimize(input(history(15)));
		expect(r.kind).toBe("skipped");
		if (r.kind === "skipped") expect(r.items).toBeLessThan(70);
	});

	it("trains 21 FSRS-6 weights that differ from the defaults and change the next interval, not the old cards", async () => {
		const r = await optimize(input(history(80)));
		expect(r.kind).toBe("trained");
		if (r.kind !== "trained") return;
		expect(r.weights).toHaveLength(21);
		expect(r.weights.every((w) => Number.isFinite(w) && Math.abs(w * 1e4 - Math.round(w * 1e4)) < 1e-6)).toBe(true);
		expect(r.weights).not.toEqual([...DEFAULT_WEIGHTS]);
		expect(r.items).toBeGreaterThan(70);

		const now = new Date(2026, 10, 20, 12).getTime();
		const prev = fromSm2({ due: now, interval: 5, ease: 2.5, reps: 3, lapses: 0 });
		const before = structuredClone(prev);
		const withDefault = review(prev, "good", now);
		const withTrained = review(prev, "good", now, r.weights);
		expect(withTrained.stability).not.toBe(withDefault.stability);
		expect(prev).toEqual(before);
	});

	it("is repeatable: the same log gives the same weights", async () => {
		const a = await optimize(input(history(80)));
		const b = await optimize(input(history(80)));
		expect(a).toEqual(b);
	});

	it("handles a few thousand cards inside the 128 MiB memory cap", async () => {
		const r = await optimize(input(history(4000, 3)));
		expect(r.kind).toBe("trained");
	}, 60_000);

	it("releases the wasm after a run", async () => {
		const glue = await import("../node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasip1-deferred.js");
		await optimize(input(history(80)));
		expect(glue.getDeferredRuntimeStats().liveInstances).toBe(0);
		await optimize(input(history(15)));
		expect(glue.getDeferredRuntimeStats().liveInstances).toBe(0);
	});
});

describe("optimize: failures name the step that broke", () => {
	const entries = history(5);
	const stageOf = async (readBad: () => Promise<ArrayBuffer>) => {
		const error = await optimize(input(entries, { readWasm: readBad })).then(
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
