import { describe, expect, it } from "vitest";
import { CardIndex, READ_CONCURRENCY, type IndexedFile, type IndexVault } from "../src/card-index";
import { DEFAULT_SYNTAX } from "../src/parser";
import { AFTER_LAYOUT_MS, IDLE_TIMEOUT_MS, scheduleIdle } from "../src/startup";

function fileOf(path: string, mtime = 1): IndexedFile {
	return { path, extension: "md", stat: { mtime } };
}

function vaultOf(notes: Record<string, string>, onRead?: (path: string) => void): IndexVault {
	const files = Object.keys(notes).map((path) => fileOf(path));
	return {
		getMarkdownFiles: () => files,
		cachedRead: async (file) => {
			onRead?.(file.path);
			const text = notes[file.path];
			if (text === undefined) throw new Error(`missing ${file.path}`);
			return text;
		},
	};
}

describe("scheduleIdle", () => {
	it("waits a fixed time after layout, then uses idle if available", () => {
		const waits: number[] = [];
		const idles: { timeout?: number }[] = [];
		let ran = false;
		scheduleIdle(
			() => {
				ran = true;
			},
			{
				idle: (cb, opts) => {
					idles.push(opts ?? {});
					cb();
				},
				timeout: (cb, ms) => {
					waits.push(ms);
					cb();
				},
			},
		);
		expect(waits).toEqual([AFTER_LAYOUT_MS]);
		expect(idles).toEqual([{ timeout: IDLE_TIMEOUT_MS }]);
		expect(ran).toBe(true);
	});

	it("runs the work after the wait when idle scheduling is missing", () => {
		const waits: number[] = [];
		let ran = false;
		scheduleIdle(
			() => {
				ran = true;
			},
			{
				timeout: (cb, ms) => {
					waits.push(ms);
					cb();
				},
			},
		);
		expect(waits).toEqual([AFTER_LAYOUT_MS]);
		expect(ran).toBe(true);
	});
});

describe("CardIndex", () => {
	it("does not read the vault until ready() is called", async () => {
		const reads: string[] = [];
		const index = new CardIndex(vaultOf({ "a.md": "- Q ;; A" }, (p) => reads.push(p)), () => DEFAULT_SYNTAX);
		expect(reads).toEqual([]);
		expect(index.cards()).toEqual([]);
		await index.ready();
		expect(reads).toEqual(["a.md"]);
		expect(index.cards().map((c) => c.question)).toEqual(["Q"]);
	});

	it("limits how many notes are read at once", async () => {
		let inflight = 0;
		let max = 0;
		const notes: Record<string, string> = {};
		for (let i = 0; i < 40; i++) notes[`n${i}.md`] = i % 5 === 0 ? `- Q${i} ;; A` : `# note ${i}`;
		const vault: IndexVault = {
			getMarkdownFiles: () => Object.keys(notes).map((path) => fileOf(path)),
			cachedRead: (file) =>
				new Promise((resolve) => {
					inflight += 1;
					max = Math.max(max, inflight);
					queueMicrotask(() => {
						inflight -= 1;
						resolve(notes[file.path] ?? "");
					});
				}),
		};
		const index = new CardIndex(vault, () => DEFAULT_SYNTAX);
		await index.ready();
		expect(max).toBeLessThanOrEqual(READ_CONCURRENCY);
		expect(max).toBeGreaterThan(1);
		expect(index.cards()).toHaveLength(8);
	});

	it("indexes a 3000-note vault and skips notes with no card marker", async () => {
		const notes: Record<string, string> = {};
		const expected: string[] = [];
		for (let i = 0; i < 3000; i++) {
			if (i % 15 === 0) {
				notes[`n${i}.md`] = `- 問題${i} ;; 答え${i}\n\n${"説明。".repeat(20)}`;
				expected.push(`問題${i}`);
			} else notes[`n${i}.md`] = `# ノート${i}\n\n${"本文です。".repeat(40)}`;
		}
		const index = new CardIndex(vaultOf(notes), () => DEFAULT_SYNTAX);
		const t0 = performance.now();
		await index.ready();
		const ms = performance.now() - t0;
		expect(index.cards().map((c) => c.question).sort()).toEqual([...expected].sort());
		expect(index.cards()).toHaveLength(expected.length);
		// eslint-disable-next-line no-console
		console.log(`CardIndex.ready 3000 in-memory notes (200 with cards): ${ms.toFixed(1)} ms`);
	});

	it("reports loading and settled without starting a read from the getters", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const index = new CardIndex(
			{
				getMarkdownFiles: () => [fileOf("a.md")],
				cachedRead: async () => {
					await gate;
					return "- Q ;; A";
				},
			},
			() => DEFAULT_SYNTAX,
		);
		expect(index.isSettled()).toBe(false);
		expect(index.isLoading()).toBe(false);
		const ready = index.ready();
		expect(index.isLoading()).toBe(true);
		expect(index.isSettled()).toBe(false);
		release();
		await ready;
		expect(index.isSettled()).toBe(true);
		expect(index.isLoading()).toBe(false);
	});

	it("is not settled while a reload is in flight", async () => {
		let pass = 0;
		let release!: () => void;
		const index = new CardIndex(
			{
				getMarkdownFiles: () => [fileOf("a.md")],
				cachedRead: async () => {
					pass += 1;
					if (pass === 1) return "- Q ;; A";
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					return "- Q ;; B";
				},
			},
			() => DEFAULT_SYNTAX,
		);
		await index.ready();
		expect(index.isSettled()).toBe(true);
		const reloading = index.reload();
		expect(index.isSettled()).toBe(false);
		expect(index.isLoading()).toBe(true);
		release();
		await reloading;
		expect(index.isSettled()).toBe(true);
		expect(index.cards().map((c) => c.answer)).toEqual(["B"]);
	});

	it("settles after a failed full read, and ready() can be retried", async () => {
		let pass = 0;
		const index = new CardIndex(
			{
				getMarkdownFiles: () => {
					pass += 1;
					if (pass === 1) throw new Error("vault missing");
					return [fileOf("a.md")];
				},
				cachedRead: async () => "- Q ;; A",
			},
			() => DEFAULT_SYNTAX,
		);
		await expect(index.ready()).rejects.toThrow("vault missing");
		expect(index.isSettled()).toBe(true);
		expect(index.isLoading()).toBe(false);
		await index.ready();
		expect(index.cards().map((c) => c.question)).toEqual(["Q"]);
	});
});
