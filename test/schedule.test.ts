import { describe, expect, it } from "vitest";
import { parseData } from "../src/data";
import { parseCards } from "../src/parser";
import { buildQueue, review } from "../src/schedule";

const NOW = new Date(2026, 10, 19, 12, 0).getTime();
const DAY = 86_400_000;

describe("review", () => {
	it("grows intervals on good and resets on again", () => {
		const s1 = review(undefined, "good", NOW);
		const s2 = review(s1, "good", NOW);
		const s3 = review(s2, "good", NOW);
		expect([s1.interval, s2.interval, s3.interval]).toEqual([1, 3, 8]);
		const lapse = review(s3, "again", NOW);
		expect(lapse).toMatchObject({ interval: 0, reps: 0, lapses: 1, due: NOW + 10 * 60_000 });
		expect(lapse.ease).toBeCloseTo(2.3);
	});

	it("orders hard < good < easy and never drops ease below 1.3", () => {
		const base = { due: NOW, interval: 10, ease: 2.5, reps: 3, lapses: 0 };
		const [h, g, e] = (["hard", "good", "easy"] as const).map((x) => review(base, x, NOW).interval);
		expect(h! < g! && g! < e!).toBe(true);
		let s = base;
		for (let i = 0; i < 20; i++) s = review(s, "hard", NOW);
		expect(s.ease).toBe(1.3);
	});

	it("makes day-scale cards due from local midnight", () => {
		const s = review(undefined, "good", NOW);
		expect(new Date(s.due).getHours()).toBe(0);
		expect(s.due).toBeGreaterThan(NOW);
		expect(s.due).toBeLessThanOrEqual(NOW + DAY);
	});
});

describe("buildQueue", () => {
	const cards = parseCards("n.md", ["- a ;; 1", "- b ;; 2", "- c ;; 3", "- d ;; 4"].join("\n"));
	const [a, b, c] = cards;

	it("returns due cards oldest first and caps new cards", () => {
		const states = {
			[a!.key]: { due: NOW - 1000, interval: 1, ease: 2.5, reps: 1, lapses: 0 },
			[b!.key]: { due: NOW - 5000, interval: 1, ease: 2.5, reps: 1, lapses: 0 },
			[c!.key]: { due: NOW + DAY, interval: 3, ease: 2.5, reps: 2, lapses: 0 },
		};
		const q = buildQueue(cards, states, NOW, 0);
		expect(q.due.map((x) => x.question)).toEqual(["b", "a"]);
		expect(q.fresh).toEqual([]);
		expect(buildQueue(cards, {}, NOW, 2).fresh.map((x) => x.question)).toEqual(["a", "b"]);
	});
});

describe("parseData", () => {
	it("falls back to defaults and drops malformed states", () => {
		expect(parseData(undefined).settings.newPerDay).toBe(20);
		const d = parseData({
			settings: { newPerDay: 5 },
			states: { "n.md#x": { due: 1, interval: 1, ease: 2.5, reps: 1, lapses: 0 }, bad: { due: "x" } },
		});
		expect(d.settings.newPerDay).toBe(5);
		expect(Object.keys(d.states)).toEqual(["n.md#x"]);
		expect(d.settings).toMatchObject({ marker: ";;", tags: [], excludedFolders: [] });
	});

	it("reads 0.1.0 data and keeps marker/filter settings", () => {
		const old = parseData({ settings: { newPerDay: 7 }, states: {}, newToday: { day: "2026-11-19", count: 2 } });
		expect(old.settings).toEqual({ newPerDay: 7, marker: ";;", tags: [], excludedFolders: [] });
		const d = parseData({ settings: { marker: "::", tags: ["#Cards"], excludedFolders: ["/Archive/"] } });
		expect(d.settings).toMatchObject({ marker: "::", tags: ["cards"], excludedFolders: ["Archive"] });
		expect(parseData({ settings: { marker: "a b" } }).settings.marker).toBe(";;");
	});
});
