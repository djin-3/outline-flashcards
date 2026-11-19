// Pure SM-2 style scheduler and queue builder. No Obsidian imports.
import type { Card } from "./parser";
import { type States, stateOf } from "./records";

export const GRADES = ["again", "hard", "good", "easy"] as const;
export type Grade = (typeof GRADES)[number];

export type ReviewState = {
	/** Epoch ms when the card is due again. */
	due: number;
	/** Days; 0 while (re)learning. */
	interval: number;
	ease: number;
	reps: number;
	lapses: number;
};

const MINUTE = 60_000;
const DAY = 86_400_000;
const START_EASE = 2.5;
const MIN_EASE = 1.3;
const RELEARN_DELAY = 10 * MINUTE;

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

/** Next interval in days for a grade (0 = see again in a few minutes). */
function nextInterval(prev: ReviewState | undefined, grade: Grade, ease: number): number {
	const reps = prev?.reps ?? 0;
	const interval = prev?.interval ?? 0;
	switch (grade) {
		case "again":
			return 0;
		case "hard":
			return reps === 0 ? 1 : Math.max(interval + 1, Math.round(interval * 1.2));
		case "good":
			if (reps === 0) return 1;
			if (reps === 1) return 3;
			return Math.max(interval + 1, Math.round(interval * ease));
		case "easy":
			return reps === 0 ? 4 : Math.max(interval + 2, Math.round(interval * ease * 1.3));
		default: {
			const _exhaustive: never = grade;
			return _exhaustive;
		}
	}
}

const EASE_DELTA: Record<Grade, number> = { again: -0.2, hard: -0.15, good: 0, easy: 0.15 };

export function review(prev: ReviewState | undefined, grade: Grade, now: number): ReviewState {
	const ease = Math.max(MIN_EASE, (prev?.ease ?? START_EASE) + EASE_DELTA[grade]);
	const interval = nextInterval(prev, grade, ease);
	const lapses = (prev?.lapses ?? 0) + (grade === "again" && (prev?.reps ?? 0) > 0 ? 1 : 0);
	const reps = grade === "again" ? 0 : (prev?.reps ?? 0) + 1;
	const due = interval === 0 ? now + RELEARN_DELAY : startOfLocalDay(now) + interval * DAY;
	return { due, interval, ease, reps, lapses };
}

/** Short label for a grade button, e.g. "10分" or "3日". */
export function previewLabel(prev: ReviewState | undefined, grade: Grade, now: number): string {
	const days = review(prev, grade, now).interval;
	return days === 0 ? "10分" : `${days}日`;
}

export type Queue = { due: Card[]; fresh: Card[] };

/**
 * Due cards (oldest first) plus up to `newLimit` unseen cards in note order.
 */
export function buildQueue(
	cards: Card[],
	states: Readonly<States>,
	now: number,
	newLimit: number,
): Queue {
	const due: Card[] = [];
	const fresh: Card[] = [];
	for (const card of cards) {
		const state = stateOf(card, states);
		if (state === undefined) {
			if (fresh.length < newLimit) fresh.push(card);
		} else if (state.due <= now) {
			due.push(card);
		}
	}
	due.sort((a, b) => (stateOf(a, states)?.due ?? 0) - (stateOf(b, states)?.due ?? 0));
	return { due, fresh };
}
