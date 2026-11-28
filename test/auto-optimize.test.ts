import { describe, expect, it } from "vitest";
import { JA } from "../src/i18n";
import { FIRST_MIN_ENTRIES, type FoldScore, MIN_TEST_ITEMS, RECHECK_MS, autoDue, describeJudgement, foldRanges, judge } from "../src/auto-optimize";
import type { AutoRecord } from "../src/fsrs-params";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 27);
const last = (over: Partial<AutoRecord> = {}): AutoRecord => ({ at: NOW - DAY, entries: 400, outcome: "kept", detail: "", ...over });
const due = (over: Partial<Parameters<typeof autoDue>[0]> = {}) => autoDue({ enabled: true, now: NOW, entries: 450, last: last(), ...over });

describe("autoDue: when the check runs", () => {
	it("waits for the first 100 lines, then runs once", () => {
		expect(due({ last: null, entries: FIRST_MIN_ENTRIES - 1 })).toBe(false);
		expect(due({ last: null, entries: FIRST_MIN_ENTRIES })).toBe(true);
	});

	it("runs again when the log has doubled since the last check", () => {
		expect(due({ entries: 799 })).toBe(false);
		expect(due({ entries: 800 })).toBe(true);
	});

	it("runs again after a month, however small the growth", () => {
		expect(due({ last: last({ at: NOW - RECHECK_MS + 1 }) })).toBe(false);
		expect(due({ last: last({ at: NOW - RECHECK_MS }) })).toBe(true);
	});

	it("never runs when switched off", () => {
		expect(due({ enabled: false, last: null, entries: 10_000 })).toBe(false);
	});

	it("does not run on a log under 100 lines, even once a month has passed", () => {
		expect(due({ entries: 99, last: last({ at: NOW - 400 * DAY, entries: 10 }) })).toBe(false);
	});

	it("a failure, a 'too few' and a hand-held record all wait for the same next condition", () => {
		for (const outcome of ["failed", "too-few", "held", "kept", "adopted"] as const) {
			expect(due({ last: last({ outcome }), entries: 450 })).toBe(false);
			expect(due({ last: last({ outcome }), entries: 800 })).toBe(true);
		}
	});

	it("a clock set back does not trigger a run (the check waits until time catches up)", () => {
		expect(due({ last: last({ at: NOW + 40 * DAY }) })).toBe(false);
	});

	it("after a trim made the log shorter than at the last check, the month rule still brings it back", () => {
		expect(due({ entries: 300, last: last({ entries: 5000, at: NOW - 31 * DAY }) })).toBe(true);
	});
});

describe("foldRanges: time-ordered test blocks", () => {
	it("is null when the blocks together would hold fewer than 300 items", () => {
		expect(foldRanges(599, 70)).toBeNull();
		expect(foldRanges(600, 70)).not.toBeNull();
	});

	it("cuts three expanding-window folds from the newest half, each tested only on items after its training set", () => {
		const folds = foldRanges(1200, 70);
		expect(folds).toEqual([
			{ trainEnd: 600, testEnd: 800 },
			{ trainEnd: 800, testEnd: 1000 },
			{ trainEnd: 1000, testEnd: 1200 },
		]);
		for (const f of folds ?? []) expect(f.trainEnd).toBeLessThan(f.testEnd);
		// The first training set is at least half the items; the last test block ends at the last item.
		expect(folds?.[0]?.trainEnd).toBeGreaterThanOrEqual(600);
		expect(folds?.at(-1)?.testEnd).toBe(1200);
	});

	it("is null when the first training set would be under the engine's minimum", () => {
		expect(foldRanges(600, 301)).toBeNull();
	});
});

const fold = (candidate: number, current = 0.4, defaults = 0.4, items = 150): FoldScore => ({ items, candidate, current, defaults });

describe("judge: keep new weights only when they beat both the weights in use and the defaults on unseen blocks", () => {
	it("adopts when every block improves and the pooled gain is large enough", () => {
		const j = judge([fold(0.38), fold(0.39), fold(0.38)]);
		expect(j).toMatchObject({ adopt: true, why: "better", wins: 3, folds: 3, testItems: 450, baselineIs: "defaults" });
		expect(j.candidate).toBeCloseTo(0.3833, 3);
		expect(j.baseline).toBeCloseTo(0.4, 6);
	});

	it("does not adopt a gain under 1.5% even if every block wins", () => {
		expect(judge([fold(0.396), fold(0.396), fold(0.396)])).toMatchObject({ adopt: false, why: "no-gain" });
		expect(judge([fold(0.393), fold(0.393), fold(0.393)])).toMatchObject({ adopt: true });
	});

	it("does not adopt when one block disagrees, even with a large pooled gain", () => {
		expect(judge([fold(0.3), fold(0.3), fold(0.43)])).toMatchObject({ adopt: false, why: "unstable", wins: 2 });
	});

	it("does not adopt when new weights are worse", () => {
		expect(judge([fold(0.42), fold(0.41), fold(0.43)])).toMatchObject({ adopt: false, why: "no-gain" });
	});

	it("must beat the weights in use when those are better than the defaults", () => {
		const j = judge([fold(0.38, 0.37, 0.4), fold(0.38, 0.37, 0.4), fold(0.38, 0.37, 0.4)]);
		expect(j).toMatchObject({ adopt: false, baselineIs: "current" });
	});

	it("must beat the defaults when the weights in use are worse than the defaults", () => {
		const j = judge([fold(0.395, 0.42, 0.4), fold(0.395, 0.42, 0.4), fold(0.395, 0.42, 0.4)]);
		expect(j).toMatchObject({ adopt: false, baselineIs: "defaults", why: "no-gain" });
	});

	it("says defaults, not current, when the two are equal (nothing has been adopted yet)", () => {
		expect(judge([fold(0.3), fold(0.3), fold(0.3)]).baselineIs).toBe("defaults");
	});

	it("does not decide on fewer than 300 test items or fewer than two blocks", () => {
		expect(judge([fold(0.3, 0.4, 0.4, 99), fold(0.3, 0.4, 0.4, 100), fold(0.3, 0.4, 0.4, 100)])).toMatchObject({ adopt: false, why: "few-test" });
		expect(judge([fold(0.3, 0.4, 0.4, MIN_TEST_ITEMS)])).toMatchObject({ adopt: false, why: "few-test" });
		expect(judge([])).toMatchObject({ adopt: false, why: "few-test" });
	});

	it("weights each block by its size when pooling", () => {
		const j = judge([fold(0.3, 0.4, 0.4, 100), fold(0.3, 0.4, 0.4, 100), fold(0.5, 0.4, 0.4, 400)]);
		expect(j.candidate).toBeCloseTo((0.3 * 200 + 0.5 * 400) / 600, 6);
	});

	it("never adopts on a number that is not finite", () => {
		expect(judge([fold(NaN), fold(0.3), fold(0.3)]).adopt).toBe(false);
	});
});

describe("describeJudgement", () => {
	it("gives the numbers the decision rested on", () => {
		const text = describeJudgement(judge([fold(0.38), fold(0.39), fold(0.38)]), JA);
		expect(text).toContain("採用しました");
		expect(text).toContain("450 件");
		expect(text).toContain("0.400");
		expect(text).toContain("0.383");
		expect(text).toContain("3/3");
		expect(describeJudgement(judge([fold(0.3), fold(0.3), fold(0.43)]), JA)).toContain("2/3");
	});
});
