import { describe, expect, it } from "vitest";
import { JA } from "../src/i18n";
import { parseData } from "../src/data";
import { type AutoRecord, type FsrsParams, NO_PARAMS, applyParams, describeAuto, describeParams, parseAutoRecord, parseFsrsParams, parseFsrsSaved, swapParams, withAuto } from "../src/fsrs-params";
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
		expect(describeParams(null, () => "x", JA)).toBe("既定のパラメータを使っています。");
		expect(describeParams(params(0.1, 5), (ms) => `day${ms}`, JA)).toBe("最適化したパラメータ（FSRS-6）を使っています。day5 に、学習に使った復習 500 件から計算しました。");
	});
});

const record = (over: Partial<AutoRecord> = {}): AutoRecord => ({ at: 9, entries: 120, outcome: "kept", detail: "見送りました。", ...over });

describe("the last automatic check", () => {
	it("is kept when the weights change, so a reset cannot erase when the last check ran", () => {
		const s = withAuto(applyParams(NO_PARAMS, params(0.1)), record());
		expect(applyParams(s, null).auto).toEqual(record());
		expect(swapParams(applyParams(s, null)).auto).toEqual(record());
	});

	it("is read back, and a malformed one is dropped without losing the weights", () => {
		expect(parseAutoRecord(record())).toEqual(record());
		expect(parseAutoRecord({ ...record(), outcome: "exploded" })).toBeNull();
		expect(parseAutoRecord({ ...record(), at: "yesterday" })).toBeNull();
		expect(parseAutoRecord({ ...record(), entries: -1 })).toBeNull();
		expect(parseFsrsSaved({ current: params(0.1), auto: { nonsense: true } })).toEqual({ current: params(0.1), previous: null, auto: null });
		expect(parseAutoRecord({ ...record(), detail: "x".repeat(1000) })?.detail).toHaveLength(300);
	});

	it("says what happened, or why nothing has yet", () => {
		const day = (ms: number) => `day${ms}`;
		expect(describeAuto(null, false, day, JA)).toBe("自動の最適化はオフです。");
		expect(describeAuto(record(), false, day, JA)).toBe("自動の最適化はオフです。");
		expect(describeAuto(null, true, day, JA)).toContain("100 件");
		expect(describeAuto(record(), true, day, JA)).toBe("最後の確認は day9。見送りました。");
	});
});

describe("saved weights and the undo slot", () => {
	it("applies new weights and remembers the ones before", () => {
		const a = applyParams(NO_PARAMS, params(0.1));
		expect(a).toEqual({ current: params(0.1), previous: null, auto: null });
		const b = applyParams(a, params(0.2));
		expect(b).toEqual({ current: params(0.2), previous: params(0.1), auto: null });
	});

	it("reset to defaults is reversible: swapping brings the weights back, swapping again resets again", () => {
		const trained = applyParams(NO_PARAMS, params(0.1));
		const reset = applyParams(trained, null);
		expect(reset).toEqual({ current: null, previous: params(0.1), auto: null });
		const restored = swapParams(reset);
		expect(restored).toEqual({ current: params(0.1), previous: null, auto: null });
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
		const saved = { current: params(0.1), previous: params(0.2), auto: { at: 9, entries: 120, outcome: "adopted", detail: "採用しました。" } };
		const roundTrip = parseData(JSON.parse(JSON.stringify(parseData({ fsrs: saved }))));
		expect(roundTrip.fsrs).toEqual(saved);
	});

	it("falls back per slot: a bad current does not lose a good previous", () => {
		const d = parseData({ fsrs: { current: { model: "FSRS-9", weights: [] }, previous: params(0.2) } });
		expect(d.fsrs).toEqual({ current: null, previous: params(0.2), auto: null });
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
		expect(previewLabel(prev, "good", now, JA, slower)).not.toBe(previewLabel(prev, "good", now, JA));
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

describe("the automatic switch and the trim time in data.json", () => {
	it("is on by default, and only an explicit false turns it off", () => {
		expect(parseData(undefined).settings.autoOptimize).toBe(true);
		expect(parseData({ settings: {} }).settings.autoOptimize).toBe(true);
		expect(parseData({ settings: { autoOptimize: "no" } }).settings.autoOptimize).toBe(true);
		expect(parseData({ settings: { autoOptimize: false } }).settings.autoOptimize).toBe(false);
	});

	it("reads the last trim time, 0 when missing or bad", () => {
		expect(parseData(undefined).logsTrimmedAt).toBe(0);
		expect(parseData({ logsTrimmedAt: 1234 }).logsTrimmedAt).toBe(1234);
		expect(parseData({ logsTrimmedAt: "x" }).logsTrimmedAt).toBe(0);
		expect(parseData({ logsTrimmedAt: -5 }).logsTrimmedAt).toBe(0);
	});

	it("opens a 0.12.0 data.json (weights without a check record) unchanged", () => {
		const d = parseData({ fsrs: { current: params(0.1), previous: null } });
		expect(d.fsrs).toEqual({ current: params(0.1), previous: null, auto: null });
		expect(d.settings.autoOptimize).toBe(true);
	});
});
