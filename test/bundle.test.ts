// The shipped main.js carries the optimizer's wasm. These tests build it for real and run it in a
// clean Node process (stubbed Obsidian API, real files), to check that it loads without touching
// the wasm, still trains, and gives the same weights as the file-based engine in the other tests.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { autoOptimize } from "../src/optimizer";
import { base64ToBytes } from "../src/embedded-wasm";
import { logLine } from "../src/review-log";
import { DEFAULT_WEIGHTS } from "../src/schedule";
import { simulate } from "./sim";

const REPO = process.cwd();
const WASM = "node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasm32-wasip1.wasm";
/** A learner unlike the defaults, so the check adopts new weights. */
const OTHER = DEFAULT_WEIGHTS.map((w, i) => ({ 4: 4, 8: 0.7, 9: 0.45, 10: 1.3, 15: 0.3, 20: 0.3 })[i] ?? w);
const START = new Date(2026, 0, 1).getTime();

let pluginDir = "";
let logText = "";
let probe: {
	requireMs: number;
	onloadMs: number;
	optimizeMs: number;
	afterLoad: { bigArrays: number; compiles: number };
	afterRun: { bigArrays: number; compiles: number };
	auto: { outcome: string } | null;
	weights: number[] | null;
	notices: string[];
};

beforeAll(() => {
	execFileSync("node", ["esbuild.config.mjs", "production"], { cwd: REPO, stdio: "pipe" });
	const vault = mkdtempSync(path.join(tmpdir(), "flashcards-bundle-"));
	pluginDir = path.join(vault, ".obsidian", "plugins", "outline-flashcards");
	mkdirSync(pluginDir, { recursive: true });
	// Only the three files Obsidian installs. No wasm file next to them.
	for (const f of ["main.js", "manifest.json", "styles.css"]) copyFileSync(path.join(REPO, f), path.join(pluginDir, f));
	logText = simulate({ truth: OTHER, days: 150, newPerDay: 10, seed: 11, start: START }).map(logLine).join("");
	writeFileSync(path.join(pluginDir, "review-log.jsonl"), logText);
	const stdout = execFileSync("node", [path.join(REPO, "test/bundle-probe.cjs"), pluginDir, REPO], { env: { ...process.env, TZ: "Asia/Tokyo" }, encoding: "utf8", maxBuffer: 1 << 24 });
	probe = JSON.parse(stdout.split("\n").find((l) => l.startsWith("PROBE "))!.slice(6));
	console.log(`main.js ${statSync(path.join(REPO, "main.js")).size} bytes; require ${probe.requireMs.toFixed(1)} ms; onload ${probe.onloadMs.toFixed(1)} ms; first optimization ${probe.optimizeMs.toFixed(0)} ms`);
}, 240_000);

describe("base64ToBytes", () => {
	it("gives back exactly the bytes of the wasm file", () => {
		const file = readFileSync(path.join(REPO, WASM));
		const back = new Uint8Array(base64ToBytes(file.toString("base64")));
		expect(back.byteLength).toBe(file.byteLength);
		expect(Buffer.from(back).equals(file)).toBe(true);
	});
});

describe("main.js with the embedded wasm", () => {
	it("is a single file: nothing in it reads a wasm file, and the install needs only three files", () => {
		const js = readFileSync(path.join(REPO, "main.js"), "utf8");
		expect(js).not.toContain("readBinary");
		expect(statSync(path.join(REPO, "main.js")).size).toBeLessThan(2.6 * 1024 * 1024);
		expect(statSync(path.join(pluginDir, "main.js")).size).toBeGreaterThan(1_864_000); // the wasm in base64 is inside
	});

	it("loads and starts without decoding or compiling the wasm", () => {
		expect(probe.afterLoad).toEqual({ bigArrays: 0, compiles: 0 });
		expect(probe.requireMs).toBeLessThan(1500);
	});

	it("decodes and compiles it only when an optimization runs", () => {
		expect(probe.afterRun.bigArrays).toBeGreaterThanOrEqual(1);
		expect(probe.afterRun.compiles).toBe(1);
	});

	it("trains and adopts through the embedded wasm, with the same weights as the file-based engine", async () => {
		expect(probe.auto?.outcome).toBe("adopted");
		expect(probe.notices).toHaveLength(1);
		const wasm = readFileSync(path.join(REPO, WASM));
		const fromFile = await autoOptimize({
			logText,
			readWasm: async () => wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer,
			timeZone: "Asia/Tokyo",
			offsetMinutes: 540,
			current: null,
		});
		expect(fromFile.kind).toBe("judged");
		if (fromFile.kind !== "judged") return;
		expect(fromFile.weights).not.toBeNull();
		expect(probe.weights).toEqual(fromFile.weights);
	}, 240_000);
});
