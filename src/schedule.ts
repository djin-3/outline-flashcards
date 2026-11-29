// FSRS scheduling (ts-fsrs, default parameters) and the queue builder. No Obsidian imports.
import { type Card as FsrsCard, Rating, State, createEmptyCard, fsrs, generatorParameters } from "ts-fsrs";
import type { Messages } from "./i18n";
import type { Card } from "./parser";
import { type States, stateOf } from "./records";

export const GRADES = ["again", "hard", "good", "easy"] as const;
export type Grade = (typeof GRADES)[number];

/** Empty custom names: the language default is used. Do not store the default labels here. */
export const EMPTY_GRADE_NAMES: Record<Grade, string> = { again: "", hard: "", good: "", easy: "" };

/** The label on a rating button (and anywhere else a grade is named). Trims; empty falls back to i18n. */
export function gradeName(grade: Grade, custom: Readonly<Record<Grade, string>>, messages: Messages): string {
	const trimmed = (custom[grade] ?? "").trim();
	return trimmed !== "" ? trimmed : messages[grade];
}

const RATING: Record<Grade, Rating.Again | Rating.Hard | Rating.Good | Rating.Easy> = {
	again: Rating.Again,
	hard: Rating.Hard,
	good: Rating.Good,
	easy: Rating.Easy,
};

export type FsrsState = 0 | 1 | 2 | 3; // State.New | Learning | Review | Relearning

/** One card's saved FSRS memory state (data.json v3). Times are epoch ms. */
export type ReviewState = {
	due: number;
	stability: number;
	difficulty: number;
	/** Days until due as scheduled at the last review; 0 while (re)learning. */
	scheduled_days: number;
	/** Index into the (re)learning steps. */
	learning_steps: number;
	reps: number;
	lapses: number;
	state: FsrsState;
	last_review: number | null;
};

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Default FSRS-6 weights, 90% retention, learning steps 1m/10m, relearning 10m, no fuzz. */
const scheduler = fsrs(generatorParameters());

/** ts-fsrs's default FSRS-6 weights (21 numbers). */
export const DEFAULT_WEIGHTS: readonly number[] = Object.freeze([...generatorParameters().w]);

/** Weights are optional: undefined means the defaults. One scheduler is kept for the last array given. */
let custom: { weights: readonly number[]; scheduler: typeof scheduler } | null = null;

function schedulerFor(weights: readonly number[] | undefined): typeof scheduler {
	if (weights === undefined) return scheduler;
	if (custom?.weights !== weights) custom = { weights, scheduler: fsrs(generatorParameters({ w: [...weights] })) };
	return custom.scheduler;
}

/** True when `weights` are the defaults (up to the float32 rounding the optimizer returns). */
export function isDefaultWeights(weights: readonly number[]): boolean {
	return weights.length === DEFAULT_WEIGHTS.length && weights.every((w, i) => Math.abs(w - (DEFAULT_WEIGHTS[i] ?? NaN)) < 1e-3);
}

function startOfLocalDay(now: number): number {
	const d = new Date(now);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
}

/** Local calendar day key, used to reset the daily new-card count. */
export function dayKey(now: number): string {
	const d = new Date(now);
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${d.getFullYear()}-${mm}-${dd}`;
}

function isFsrsState(n: number): n is FsrsState {
	return n === State.New || n === State.Learning || n === State.Review || n === State.Relearning;
}

/** `now` clamps last_review: a clock behind another synced device must not make ts-fsrs throw. */
function toFsrs(s: ReviewState, now: number): FsrsCard {
	return {
		due: new Date(s.due),
		stability: s.stability,
		difficulty: s.difficulty,
		elapsed_days: 0,
		scheduled_days: s.scheduled_days,
		learning_steps: s.learning_steps,
		reps: s.reps,
		lapses: s.lapses,
		state: s.state,
		last_review: s.last_review === null ? undefined : new Date(Math.min(s.last_review, now)),
	};
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

function fromFsrs(c: FsrsCard, now: number): ReviewState {
	const state = Number(c.state);
	if (!isFsrsState(state)) throw new Error(`unreachable: ts-fsrs returned state ${state}`);
	// Day-scale cards are due from local midnight, so "due in 1 day" means any time tomorrow.
	const due = state === State.Review ? startOfLocalDay(now) + c.scheduled_days * DAY : c.due.getTime();
	return {
		due,
		// 4 decimals: far finer than FSRS can resolve; drops float noise like 6.875000000000001.
		stability: round4(c.stability),
		difficulty: round4(c.difficulty),
		scheduled_days: c.scheduled_days,
		learning_steps: c.learning_steps,
		reps: c.reps,
		lapses: c.lapses,
		state,
		last_review: c.last_review?.getTime() ?? now,
	};
}

/** The state after rating a card (`prev` undefined = never reviewed). Other cards are never touched. */
export function review(prev: ReviewState | undefined, grade: Grade, now: number, weights?: readonly number[]): ReviewState {
	const card = prev ? toFsrs(prev, now) : createEmptyCard(new Date(now));
	return fromFsrs(schedulerFor(weights).next(card, new Date(now), RATING[grade]).card, now);
}

/** Still in (re)learning steps: shown again in the same session. */
export function isShortTerm(s: ReviewState): boolean {
	return s.state === State.Learning || s.state === State.Relearning;
}

/** Short label for a grade button: "1m", "10m", "3d", "2mo" in English; "1分", "10分", "3日", "2か月" in Japanese. */
export function previewLabel(prev: ReviewState | undefined, grade: Grade, now: number, m: Messages, weights?: readonly number[]): string {
	const next = review(prev, grade, now, weights);
	if (isShortTerm(next)) {
		const minutes = Math.max(1, Math.round((next.due - now) / MINUTE));
		return minutes < 60 ? m.minutes(minutes) : m.hours(Math.round(minutes / 60));
	}
	const days = next.scheduled_days;
	if (days < 100) return m.days(days);
	if (days < 365) return m.months(Math.round(days / 30));
	return m.years(Math.round((days / 365) * 10) / 10);
}

/**
 * SM-2 record (0.1–0.5) to FSRS, deterministic:
 * - interval ≥ 1 day: Review state, stability = interval (at 90% retention FSRS's
 *   interval equals stability), last review = due − interval.
 * - interval 0 (was rated Again): Learning, or Relearning if it had lapses;
 *   stability = FSRS's initial stability for Again, last review = due − 10 min.
 * - difficulty from ease, linear: 2.5 (start) → 5, 1.3 (floor) → 10, clamped to [1, 10].
 * - due, reps and lapses are kept.
 */
export function fromSm2(old: { due: number; interval: number; ease: number; reps: number; lapses: number }): ReviewState {
	const difficulty = round4(Math.min(10, Math.max(1, 5 + ((2.5 - old.ease) * 5) / 1.2)));
	const base = { due: old.due, difficulty, learning_steps: 0, reps: old.reps, lapses: old.lapses };
	if (old.interval >= 1) {
		return { ...base, stability: old.interval, scheduled_days: old.interval, state: State.Review, last_review: old.due - old.interval * DAY };
	}
	const w0 = scheduler.parameters.w[0] ?? 0.212;
	return { ...base, stability: w0, scheduled_days: 0, state: old.lapses > 0 ? State.Relearning : State.Learning, last_review: old.due - 10 * MINUTE };
}

/** Parses a v3 state; null when any field is missing or out of range. */
export function parseFsrsState(v: Record<string, unknown>): ReviewState | null {
	const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
	const due = n(v.due);
	const stability = n(v.stability);
	const difficulty = n(v.difficulty);
	const scheduled = n(v.scheduled_days);
	const steps = n(v.learning_steps);
	const reps = n(v.reps);
	const lapses = n(v.lapses);
	const state = n(v.state);
	const last = v.last_review === null ? null : n(v.last_review);
	if (due === null || stability === null || difficulty === null || scheduled === null || steps === null || reps === null || lapses === null || state === null) return null;
	if (last === null && v.last_review !== null) return null;
	if (!isFsrsState(state) || stability <= 0) return null;
	return { due, stability, difficulty, scheduled_days: scheduled, learning_steps: steps, reps, lapses, state, last_review: last };
}

export type Queue = { due: Card[]; fresh: Card[] };

/**
 * Due cards (oldest first) plus up to `newLimit` unseen cards in note order.
 */
export function buildQueue(cards: Card[], states: Readonly<States>, now: number, newLimit: number): Queue {
	const due: { card: Card; at: number }[] = [];
	const fresh: Card[] = [];
	for (const card of cards) {
		const state = stateOf(card, states);
		if (state === undefined) {
			if (fresh.length < newLimit) fresh.push(card);
		} else if (state.due <= now) {
			due.push({ card, at: state.due });
		}
	}
	due.sort((a, b) => a.at - b.at);
	return { due: due.map((d) => d.card), fresh };
}

/**
 * A copy of `items` in a new order. `random` is like Math.random: each call
 * returns a number in [0, 1). The input is not mutated.
 */
export function shuffle<T>(items: readonly T[], random: () => number): T[] {
	const out = items.slice();
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		const a = out[i]!;
		out[i] = out[j]!;
		out[j] = a;
	}
	return out;
}

/**
 * The cards shown at session start. Off: due (oldest first), then new, in the
 * order `buildQueue` already chose. On: the same cards, shuffled together.
 * The daily new-card cap is applied before this, so the set does not change.
 */
export function sessionCards(queue: Queue, opts: { randomOrder: boolean; random?: () => number }): Card[] {
	const cards = [...queue.due, ...queue.fresh];
	return opts.randomOrder ? shuffle(cards, opts.random ?? Math.random) : cards;
}
