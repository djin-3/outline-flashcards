// When to optimize the FSRS weights by themselves, and whether to keep the result.
// Pure: no Obsidian, no wasm. The optimizer feeds numbers in and acts on the answer.
import type { AutoRecord } from "./fsrs-params";

const DAY = 86_400_000;

/** The first check waits for this many review-log lines. */
export const FIRST_MIN_ENTRIES = 100;
/** Later checks run when the log has doubled since the last one, or after this long. */
export const RECHECK_MS = 30 * DAY;

export type AutoDueInput = {
	enabled: boolean;
	now: number;
	/** Lines in review-log.jsonl now. */
	entries: number;
	/** The last check (or manual step back), if any. */
	last: AutoRecord | null;
};

/**
 * Whether the automatic check should run. Every outcome, including a failure,
 * is saved as `last`, so a check that failed or found nothing waits for the
 * next doubling or the next month instead of repeating on every launch.
 */
export function autoDue({ enabled, now, entries, last }: AutoDueInput): boolean {
	if (!enabled || entries < FIRST_MIN_ENTRIES) return false;
	if (last === null) return true;
	if (entries >= 2 * Math.max(last.entries, 1)) return true;
	// A clock set back makes `now - last.at` negative; that waits, it does not run.
	return now - last.at >= RECHECK_MS;
}

/** Items the check reads at most (the newest). Bounds the time on a phone. */
export const MAX_ITEMS = 30_000;
/** Log lines the check reads at most. The wasm ran out of memory at about 390,000; 200,000 was fine. */
export const MAX_ENTRIES = 120_000;
/** The time-ordered test blocks: the last 3 sixths of the items, each tested on weights trained only on what came before it. */
export const FOLDS = 3;
/** Fewest items in all test blocks together. Fewer than this and a win could be luck. */
export const MIN_TEST_ITEMS = 300;
/** The new weights must lower the log loss by at least this fraction (1.5%). */
export const MIN_GAIN = 0.015;

export type FoldRange = { trainEnd: number; testEnd: number };

/**
 * Cuts `n` chronological items into FOLDS expanding-window splits: the test
 * block of each fold is a sixth of the items, and its training set is every
 * item before it. Null when even the smallest training set would be under
 * `minTrain` or the test blocks together would be under MIN_TEST_ITEMS.
 */
export function foldRanges(n: number, minTrain: number): FoldRange[] | null {
	const block = Math.floor(n / (2 * FOLDS));
	if (block * FOLDS < MIN_TEST_ITEMS || n - FOLDS * block < minTrain) return null;
	return Array.from({ length: FOLDS }, (_, k) => ({ trainEnd: n - (FOLDS - k) * block, testEnd: n - (FOLDS - k - 1) * block }));
}

/** Mean log loss (lower is better) of three weight sets on one test block. */
export type FoldScore = { items: number; candidate: number; current: number; defaults: number };

export type Judgement = {
	adopt: boolean;
	why: "better" | "no-gain" | "unstable" | "few-test";
	testItems: number;
	/** Pooled log loss of the new weights, and of the best of (current, defaults). */
	candidate: number;
	baseline: number;
	baselineIs: "current" | "defaults";
	/** Test blocks where the new weights did better than the baseline, out of `folds`. */
	wins: number;
	folds: number;
};

const pooled = (scores: readonly FoldScore[], pick: (s: FoldScore) => number): number => {
	const total = scores.reduce((sum, s) => sum + s.items, 0);
	return total === 0 ? NaN : scores.reduce((sum, s) => sum + s.items * pick(s), 0) / total;
};

/**
 * Keeps the new weights only if, on test blocks they were not trained on, they
 * predict recall better than both the weights in use and the defaults: the
 * pooled log loss falls by at least MIN_GAIN, and every block agrees.
 */
export function judge(scores: readonly FoldScore[]): Judgement {
	const testItems = scores.reduce((sum, s) => sum + s.items, 0);
	const candidate = pooled(scores, (s) => s.candidate);
	const current = pooled(scores, (s) => s.current);
	const defaults = pooled(scores, (s) => s.defaults);
	const baselineIs = current < defaults ? "current" : "defaults";
	const baseline = baselineIs === "current" ? current : defaults;
	const wins = scores.filter((s) => s.candidate < s[baselineIs]).length;
	const base = { testItems, candidate, baseline, baselineIs, wins, folds: scores.length } as const;
	if (!Number.isFinite(candidate) || !Number.isFinite(baseline)) return { ...base, adopt: false, why: "few-test" };
	// One block is a single draw: it cannot show that a win repeats.
	if (testItems < MIN_TEST_ITEMS || scores.length < 2) return { ...base, adopt: false, why: "few-test" };
	if ((baseline - candidate) / baseline < MIN_GAIN) return { ...base, adopt: false, why: "no-gain" };
	if (wins < scores.length) return { ...base, adopt: false, why: "unstable" };
	return { ...base, adopt: true, why: "better" };
}

const f3 = (x: number) => x.toFixed(3);

/** One Japanese sentence about a judged check, for the settings tab. */
export function describeJudgement(j: Judgement): string {
	const against = j.baselineIs === "current" ? "今の係数" : "既定の係数";
	const numbers = `未学習の ${j.testItems} 件で、予測のはずれ（log loss、小さいほど良い）は ${against} ${f3(j.baseline)}、新しい係数 ${f3(j.candidate)}`;
	switch (j.why) {
		case "better":
			return `採用しました。${numbers}（${j.wins}/${j.folds} 回で改善）。`;
		case "no-gain":
			return `見送りました。${numbers}で、差が小さいためです。`;
		case "unstable":
			return `見送りました。${numbers}ですが、改善したのは ${j.wins}/${j.folds} 回だけでした。`;
		case "few-test":
			return "見送りました。比べられる復習がまだ少ないためです。";
	}
}

/** The saved record of a check that stopped before judging because there were too few items. */
export function tooFewDetail(items: number): string {
	return `見送りました。学習に使える復習が ${items} 件で、まだ少ないため既定の係数のままです。`;
}
