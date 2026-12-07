import { afterEach, describe, expect, it, vi } from "vitest";
import { afterIfSlow, errorTextOf, revealDeckWhenReady, throttle } from "../src/loading";

afterEach(() => {
	vi.useRealTimers();
});

describe("afterIfSlow", () => {
	it("does not call onSlow when the work finishes first", async () => {
		vi.useFakeTimers();
		let slow = 0;
		let stopped = 0;
		const done = afterIfSlow(Promise.resolve("ok"), 50, () => {
			slow += 1;
			return () => {
				stopped += 1;
			};
		});
		await vi.advanceTimersByTimeAsync(50);
		await expect(done).resolves.toBe("ok");
		expect(slow).toBe(0);
		expect(stopped).toBe(0);
	});

	it("calls onSlow after the wait, then the cleanup when the work finishes", async () => {
		vi.useFakeTimers();
		let resolve!: (value: string) => void;
		const work = new Promise<string>((r) => {
			resolve = r;
		});
		let slow = 0;
		let stopped = 0;
		const done = afterIfSlow(work, 50, () => {
			slow += 1;
			return () => {
				stopped += 1;
			};
		});
		await vi.advanceTimersByTimeAsync(49);
		expect(slow).toBe(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(slow).toBe(1);
		expect(stopped).toBe(0);
		resolve("ok");
		await expect(done).resolves.toBe("ok");
		expect(stopped).toBe(1);
	});

	it("still runs the cleanup when the work fails after onSlow", async () => {
		vi.useFakeTimers();
		let reject!: (error: Error) => void;
		const work = new Promise<string>((_, r) => {
			reject = r;
		});
		let stopped = 0;
		const done = afterIfSlow(work, 10, () => () => {
			stopped += 1;
		});
		await vi.advanceTimersByTimeAsync(10);
		reject(new Error("no"));
		await expect(done).rejects.toThrow("no");
		expect(stopped).toBe(1);
	});
});

describe("revealDeckWhenReady", () => {
	it("fills the open modal after a successful load", async () => {
		const events: string[] = [];
		const result = await revealDeckWhenReady({
			load: async () => {
				events.push("load");
			},
			stillOpen: () => true,
			showRows: () => events.push("rows"),
			showError: () => events.push("error"),
			errorText: errorTextOf,
		});
		expect(result).toBe("filled");
		expect(events).toEqual(["load", "rows"]);
	});

	it("does nothing when the modal was closed before the load finished", async () => {
		const events: string[] = [];
		const result = await revealDeckWhenReady({
			load: async () => {
				events.push("load");
			},
			stillOpen: () => false,
			showRows: () => events.push("rows"),
			showError: () => events.push("error"),
			errorText: errorTextOf,
		});
		expect(result).toBe("closed");
		expect(events).toEqual(["load"]);
	});

	it("shows the error in an open modal and does not leave it loading", async () => {
		const events: string[] = [];
		const result = await revealDeckWhenReady({
			load: async () => {
				throw new Error("disk full");
			},
			stillOpen: () => true,
			showRows: () => events.push("rows"),
			showError: (message) => events.push(message),
			errorText: errorTextOf,
		});
		expect(result).toBe("error");
		expect(events).toEqual(["disk full"]);
	});

	it("does nothing when the modal was closed before a failed load is reported", async () => {
		const events: string[] = [];
		const result = await revealDeckWhenReady({
			load: async () => {
				throw new Error("disk full");
			},
			stillOpen: () => false,
			showRows: () => events.push("rows"),
			showError: (message) => events.push(message),
			errorText: errorTextOf,
		});
		expect(result).toBe("closed");
		expect(events).toEqual([]);
	});
});

describe("throttle", () => {
	it("passes the first value at once, then the latest once per interval", async () => {
		vi.useFakeTimers();
		const seen: number[] = [];
		const t = throttle((v: number) => seen.push(v), 80);
		t.update(1);
		t.update(2);
		t.update(3);
		expect(seen).toEqual([1]);
		await vi.advanceTimersByTimeAsync(80);
		expect(seen).toEqual([1, 3]);
	});

	it("flush delivers the latest value now and cancels the pending one", async () => {
		vi.useFakeTimers();
		const seen: number[] = [];
		const t = throttle((v: number) => seen.push(v), 80);
		t.update(1);
		t.update(2);
		t.flush();
		expect(seen).toEqual([1, 2]);
		await vi.advanceTimersByTimeAsync(80);
		expect(seen).toEqual([1, 2]);
	});

	it("flush before any update does nothing", () => {
		const seen: number[] = [];
		throttle((v: number) => seen.push(v), 80).flush();
		expect(seen).toEqual([]);
	});
});
