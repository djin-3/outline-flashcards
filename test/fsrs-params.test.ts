import { describe, expect, it } from "vitest";
import { parseData } from "../src/data";
import { type FsrsParams, NO_PARAMS, applyParams, describeParams, parseFsrsParams, parseFsrsSaved, swapParams } from "../src/fsrs-params";
import { DEFAULT_WEIGHTS, fromSm2, isDefaultWeights, previewLabel, review } from "../src/schedule";

const weights = (bump = 0) => DEFAULT_WEIGHTS.map((w) => w + bump);
const params = (bump: number, at = 1): FsrsParams => ({ model: "FSRS-6", weights: weights(bump), at, items: 500 });

describe("parseFsrsParams", () => {
	it("accepts 21 finite numbers with the model version, and keeps the model", () => {
		expect(parseFsrsParams(params(0.1))).toEqual(params(0.1));
		expect(parseFsrsParams(params(0))?.model).toBe("FSRS-6");
	});

	it("drops anything it cannot trust, so the defaults are used", () => {
		expect(parseFsrsParams(null)).toBeNull();
		expect(parseFsrsParams({ ...params(0), model: "FSRS-7" })).toBeNull();
		expect(parseFsrsParams({ ...params(0), model: undefined })).toBeNull();
		expect(parseFsrsParams({ ...params(0), weights: weights().slice(0, 20) })).toBeNull();
		expect(parseFsrsParams({ ...params(0), weights: [...weights(), 1] })).toBeNull(); // 22 numbers
		expect(parseFsrsParams({ ...params(0), weights: [...weights().slice(0, 20), "x"] })).toBeNull();
		expect(parseFsrsParams({ ...params(0), weights: [...weights().slice(0, 20), NaN] })).toBeNull();
		expect(parseFsrsParams({ ...params(0), weights: [...weights().slice(0, 20), null] })).toBeNull();
	});

	it("tolerates missing metadata", () => {
		expect(parseFsrsParams({ model: "FSRS-6", weights: weights() })).toMatchObject({ at: 0, items: 0 });
	});
});

describe("describeParams", () => {
	it("says defaults, or when and from how many reviews the weights were trained", () => {
		expect(describeParams(null, () => "x")).toBe("既定の係数を使っています。");
		expect(describeParams(params(0.1, 5), (ms) => `day${ms}`)).toBe("最適化した係数（FSRS-6）を使っています。day5 に、学習に使った復習 500 件から計算しました。");
	});
});

describe("saved weights and the undo slot", () => {
	it("applies new weights and remembers the ones before", () => {
		const a = applyParams(NO_PARAMS, params(0.1));
		expect(a).toEqual({ current: params(0.1), previous: null });
		const b = applyParams(a, params(0.2));
		expect(b).toEqual({ current: params(0.2), previous: params(0.1) });
	});

	it("reset to defaults is reversible: swapping brings the weights back, swapping again resets again", () => {
		const trained = applyParams(NO_PARAMS, params(0.1));
		const reset = applyParams(trained, null);
		expect(reset).toEqual({ current: null, previous: params(0.1) });
		const restored = swapParams(reset);
		expect(restored).toEqual({ current: params(0.1), previous: null });
		expect(swapParams(restored)).toEqual(reset);
	});

	it("does not mutate what it was given", () => {
		const start = applyParams(NO_PARAMS, params(0.1));
		const copy = structuredClone(start);
		applyParams(start, null);
		swapParams(start);
		expect(start).toEqual(copy);
	});
});

describe("data.json", () => {
	it("has no weights by default and reads a saved set back", () => {
		expect(parseData(undefined).fsrs).toEqual(NO_PARAMS);
		const saved = { current: params(0.1), previous: params(0.2) };
		const roundTrip = parseData(JSON.parse(JSON.stringify(parseData({ fsrs: saved }))));
		expect(roundTrip.fsrs).toEqual(saved);
	});

	it("falls back per slot: a bad current does not lose a good previous", () => {
		const d = parseData({ fsrs: { current: { model: "FSRS-9", weights: [] }, previous: params(0.2) } });
		expect(d.fsrs).toEqual({ current: null, previous: params(0.2) });
	});

	it("does not touch settings or card records", () => {
		const d = parseData({ settings: { newPerDay: 7 }, fsrs: { current: params(0.1) } });
		expect(d.settings.newPerDay).toBe(7);
		expect(d.states).toEqual({});
	});
});

describe("scheduling with weights", () => {
	const now = new Date(2026, 10, 20, 12).getTime();
	const prev = fromSm2({ due: now, interval: 6, ease: 2.5, reps: 3, lapses: 0 });

	it("uses the defaults when no weights are given, and when the given ones are the defaults", () => {
		expect(review(prev, "good", now, [...DEFAULT_WEIGHTS])).toEqual(review(prev, "good", now));
	});

	it("uses the given weights for the next rating (interval and preview both)", () => {
		const slower = weights().map((w, i) => (i === 8 ? w - 1 : w)); // w8 drives stability growth after Good
		const d = review(prev, "good", now);
		const s = review(prev, "good", now, slower);
		expect(s.stability).toBeLessThan(d.stability);
		expect(s.scheduled_days).toBeLessThanOrEqual(d.scheduled_days);
		expect(previewLabel(prev, "good", now, slower)).not.toBe(previewLabel(prev, "good", now));
	});

	it("never changes a record that was not rated", () => {
		const copy = structuredClone(prev);
		review(prev, "again", now, weights(0.05));
		expect(prev).toEqual(copy);
	});

	it("tells the default weights apart from trained ones, allowing float32 rounding", () => {
		expect(isDefaultWeights(DEFAULT_WEIGHTS.map((w) => Math.fround(w)))).toBe(true);
		expect(isDefaultWeights(weights(0.5))).toBe(false);
		expect(isDefaultWeights([...DEFAULT_WEIGHTS].slice(0, 20))).toBe(false);
	});
});
