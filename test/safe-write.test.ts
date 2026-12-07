import { describe, expect, it } from "vitest";
import { type FileAdapter, SerialLock, recoverFile, replaceFile } from "../src/safe-write";

/** In-memory files. `crashAfter` stops the process (throws) once that many mutations have happened. */
function fakeFiles(initial: Record<string, string>, opts: { crashAfter?: number; corruptWrite?: boolean } = {}) {
	const files = new Map(Object.entries(initial));
	let mutations = 0;
	const tick = () => {
		if (opts.crashAfter !== undefined && mutations >= opts.crashAfter) throw new Error("crash");
		mutations++;
	};
	const adapter: FileAdapter = {
		exists: async (p) => files.has(p),
		read: async (p) => {
			const v = files.get(p);
			if (v === undefined) throw new Error(`ENOENT ${p}`);
			return v;
		},
		write: async (p, d) => {
			tick();
			files.set(p, opts.corruptWrite ? d.slice(0, d.length >> 1) : d);
		},
		rename: async (a, b) => {
			tick();
			const v = files.get(a);
			if (v === undefined) throw new Error(`ENOENT ${a}`);
			// Like mobile file systems: refuse to overwrite.
			if (files.has(b)) throw new Error(`EEXIST ${b}`);
			files.delete(a);
			files.set(b, v);
		},
		remove: async (p) => {
			tick();
			files.delete(p);
		},
	};
	return { files, adapter, mutations: () => mutations };
}

const PATH = "plugin/review-log.jsonl";
const OLD = "old line 1\nold line 2\nold line 3\n";
const NEW = "new line\n";

describe("replaceFile", () => {
	it("replaces the content and leaves no temporary files", async () => {
		const { files, adapter } = fakeFiles({ [PATH]: OLD });
		await replaceFile(adapter, PATH, NEW);
		expect([...files.keys()]).toEqual([PATH]);
		expect(files.get(PATH)).toBe(NEW);
	});

	it("creates the file when there was none", async () => {
		const { files, adapter } = fakeFiles({});
		await replaceFile(adapter, PATH, NEW);
		expect(files.get(PATH)).toBe(NEW);
		expect(files.size).toBe(1);
	});

	it("leaves the old file untouched when the copy does not read back the same", async () => {
		const { files, adapter } = fakeFiles({ [PATH]: OLD }, { corruptWrite: true });
		await expect(replaceFile(adapter, PATH, NEW)).rejects.toThrow(/did not read back/);
		expect(files.get(PATH)).toBe(OLD);
		expect([...files.keys()]).toEqual([PATH]);
	});

	it("a crash at any step leaves the old text or the new text after recovery, never a missing or half file", async () => {
		const full = fakeFiles({ [PATH]: OLD });
		await replaceFile(full.adapter, PATH, NEW);
		const total = full.mutations();
		expect(total).toBeGreaterThanOrEqual(4);
		const outcomes = new Set<string>();
		for (let crashAfter = 0; crashAfter <= total; crashAfter++) {
			const fake = fakeFiles({ [PATH]: OLD }, { crashAfter });
			await replaceFile(fake.adapter, PATH, NEW).catch(() => undefined);
			// The app restarts: a fresh adapter over the same files, no crash this time.
			const after = fakeFiles(Object.fromEntries(fake.files));
			await recoverFile(after.adapter, PATH);
			const text = after.files.get(PATH);
			expect([OLD, NEW], `crash after ${crashAfter} steps`).toContain(text);
			expect([...after.files.keys()], `crash after ${crashAfter} steps`).toEqual([PATH]);
			outcomes.add(text === OLD ? "old" : "new");
		}
		// Both sides of the switch are reached.
		expect(outcomes).toEqual(new Set(["old", "new"]));
	});

	it("a crash while creating a file that did not exist leaves no file and no leftovers after recovery", async () => {
		for (let crashAfter = 0; crashAfter <= 3; crashAfter++) {
			const fake = fakeFiles({}, { crashAfter });
			await replaceFile(fake.adapter, PATH, NEW).catch(() => undefined);
			const after = fakeFiles(Object.fromEntries(fake.files));
			await recoverFile(after.adapter, PATH);
			expect([undefined, NEW]).toContain(after.files.get(PATH));
			expect(after.files.size).toBe(after.files.has(PATH) ? 1 : 0);
		}
	});
});

describe("recoverFile", () => {
	it("restores the backup when the app stopped between the two renames", async () => {
		const { files, adapter } = fakeFiles({ [`${PATH}.bak`]: OLD, [`${PATH}.tmp`]: NEW });
		await recoverFile(adapter, PATH);
		expect(files.get(PATH)).toBe(OLD);
		expect(files.size).toBe(1);
	});

	it("removes leftovers when the real file is there", async () => {
		const { files, adapter } = fakeFiles({ [PATH]: NEW, [`${PATH}.bak`]: OLD, [`${PATH}.tmp`]: "half" });
		await recoverFile(adapter, PATH);
		expect([...files.entries()]).toEqual([[PATH, NEW]]);
	});

	it("does nothing when there is nothing to recover", async () => {
		const { files, adapter } = fakeFiles({ [PATH]: OLD });
		await recoverFile(adapter, PATH);
		expect([...files.entries()]).toEqual([[PATH, OLD]]);
	});
});

describe("SerialLock", () => {
	it("runs jobs one after another, in the order given", async () => {
		const lock = new SerialLock();
		const order: string[] = [];
		const slow = lock.run(async () => {
			await new Promise((r) => setTimeout(r, 10));
			order.push("first");
		});
		const fast = lock.run(async () => {
			order.push("second");
		});
		await Promise.all([slow, fast]);
		expect(order).toEqual(["first", "second"]);
	});

	it("a failed job rejects its own caller and does not stop the next", async () => {
		const lock = new SerialLock();
		const failed = lock.run(async () => {
			throw new Error("boom");
		});
		const next = lock.run(async () => "ok");
		await expect(failed).rejects.toThrow("boom");
		await expect(next).resolves.toBe("ok");
	});
});
