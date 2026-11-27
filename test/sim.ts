// A fake learner, for tests only. It reviews cards with the plugin's own scheduler,
// but whether a card is remembered is drawn from a "true" set of FSRS-6 weights.
// So a log from weights equal to the defaults is a case where nothing should be
// adopted, and a log from other weights is a case where something should.
import type { LogEntry } from "../src/review-log";
import { type ReviewState, review } from "../src/schedule";

const DAY = 86_400_000;
const MINUTE = 60_000;

/** Seeded uniform [0, 1). */
export function rng(seed: number): () => number {
	let x = seed >>> 0 || 1;
	return () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function retrievability(w: readonly number[], s: ReviewState, now: number): number {
	const decay = w[20] ?? 0.1542;
	const factor = Math.pow(0.9, -1 / decay) - 1;
	const days = Math.max(0, (now - (s.last_review ?? now)) / DAY);
	return Math.pow(1 + (factor * days) / s.stability, -decay);
}

export type SimOptions = {
	/** The weights that decide what the learner remembers. */
	truth: readonly number[];
	/** Weights the scheduler uses to space the reviews (what the app had at the time). */
	scheduler?: readonly number[];
	days: number;
	newPerDay: number;
	seed: number;
	/** Epoch ms of local midnight of day 0. */
	start: number;
};

/** Daily reviews of every due card, in the order the plugin would log them. */
export function simulate(opts: SimOptions): LogEntry[] {
	const rand = rng(opts.seed);
	const log: LogEntry[] = [];
	// `state` is what the app knows and schedules by; `memory` is what the learner's memory really is.
	const cards: { key: string; state: ReviewState | undefined; memory: ReviewState | undefined }[] = [];
	for (let d = 0; d < opts.days; d++) {
		const dayStart = opts.start + d * DAY;
		const dayEnd = dayStart + DAY;
		for (let i = 0; i < opts.newPerDay; i++) cards.push({ key: `card${cards.length}`, state: undefined, memory: undefined });
		let clock = dayStart + 9 * 60 * MINUTE;
		for (const card of cards) {
			if (card.state !== undefined && card.state.due >= dayEnd) continue;
			if (card.state === undefined && !(cards.indexOf(card) >= cards.length - opts.newPerDay)) continue;
			let now = Math.max(clock, card.state?.due ?? 0);
			for (let step = 0; step < 12 && now < dayEnd; step++) {
				const p = card.memory === undefined ? 0.9 : retrievability(opts.truth, card.memory, now);
				const u = rand();
				const grade = u >= p ? "again" : rand() < 0.1 ? "hard" : rand() < 0.8 ? "good" : "easy";
				const before = (card.state?.state ?? 0) as LogEntry["s"];
				const next = review(card.state, grade, now, opts.scheduler);
				log.push({ k: card.key as LogEntry["k"], t: now, r: grade === "again" ? 1 : grade === "hard" ? 2 : grade === "good" ? 3 : 4, s: before });
				card.state = next;
				card.memory = review(card.memory, grade, now, opts.truth);
				clock += MINUTE;
				if (next.due >= dayEnd) break;
				now = next.due;
			}
		}
	}
	return log;
}
