// Pure review-session logic: finding a card again after an edit, picking up
// cards made while editing, and which key does what. No Obsidian imports.
import { type Card, type RecordKey, normalizeQuestion } from "./parser";
import { type States, stateOf } from "./records";
import { tagMatches } from "./filter";
import type { Messages } from "./i18n";
import { GRADES, type Grade, isShortTerm } from "./schedule";

/**
 * Finds `card` among a note's freshly parsed cards: by block id when it has
 * one, else by question (same indent, then nearest line, breaks ties).
 * A first rating appends an id to the line; the queue card still has none,
 * so a same-question match that now has an id is accepted (prefer one that
 * still has none, so a sibling with the same question is not stolen).
 */
export function relocate(card: Card, noteCards: readonly Card[]): Card | null {
	if (card.blockId !== null) return noteCards.find((c) => c.blockId === card.blockId) ?? null;
	const wanted = normalizeQuestion(card.question);
	const matches = noteCards.filter((c) => c.kind === card.kind && normalizeQuestion(c.question) === wanted);
	const rank = (c: Card) => (c.blockId === null ? 0 : 1_000_000_000) + (c.indent === card.indent ? 0 : 1_000_000) + Math.abs(c.line - card.line);
	return [...matches].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** Keys a session has already queued, so a card is never added twice. */
export function keysOf(card: Card): RecordKey[] {
	return card.blockId === null ? [card.legacyId] : [card.blockId, card.legacyId];
}

export type Refresh = {
	queue: Card[];
	/** The card on screen is no longer in the note. */
	currentGone: boolean;
	added: Card[];
};

/**
 * Updates a session queue after one note changed (or moved from `oldPath`).
 * queue[0] is the card on screen: it is replaced by its new version, or kept
 * as-is with `currentGone` when it was removed. Other removed cards are
 * dropped. Unseen new cards from the note go to the end, within the slots
 * left by `newRemaining` minus new cards already waiting in the queue.
 */
export function refreshQueue(args: {
	queue: readonly Card[];
	path: string;
	oldPath?: string;
	noteCards: readonly Card[];
	seen: ReadonlySet<RecordKey>;
	states: Readonly<States>;
	newRemaining: number;
}): Refresh {
	const from = args.oldPath ?? args.path;
	let currentGone = false;
	const queue: Card[] = [];
	args.queue.forEach((card, i) => {
		if (card.path !== from) return void queue.push(card);
		const found = relocate(card, args.noteCards);
		if (found) queue.push(found);
		else if (i === 0) {
			currentGone = true;
			queue.push(card);
		}
	});
	const waitingNew = queue.filter((c, i) => !(i === 0 && currentGone) && stateOf(c, args.states) === undefined).length;
	const slots = Math.max(0, args.newRemaining - waitingNew);
	const inQueue = new Set(queue.flatMap(keysOf));
	const added = args.noteCards
		.filter((c) => stateOf(c, args.states) === undefined && !keysOf(c).some((k) => args.seen.has(k) || inQueue.has(k)))
		.slice(0, slots);
	return { queue: [...queue, ...added], currentGone, added };
}

export type Phase = "question" | "answer" | "gone" | "done";
export type KeyAction = { kind: "reveal" } | { kind: "next" } | { kind: "grade"; grade: Grade } | { kind: "undo" };

/**
 * What a key press in the review modal does. Never while typing in an editable
 * element, so typing in the editor never grades a card. Undo is Backspace, z,
 * or modifier+z (Ctrl/Cmd+Z), in any phase. Other shortcuts stay plain keys.
 */
export function keyAction(key: { key: string; modified: boolean; inEditable: boolean }, phase: Phase): KeyAction | null {
	if (key.inEditable) return null;
	if (key.key === "Backspace" && !key.modified) return { kind: "undo" };
	if (key.key === "z" || key.key === "Z") return { kind: "undo" };
	if (key.modified) return null;
	switch (phase) {
		case "question":
			return key.key === " " || key.key === "Enter" ? { kind: "reveal" } : null;
		case "answer": {
			const grade = GRADES[Number(key.key) - 1];
			return /^[1-4]$/.test(key.key) && grade ? { kind: "grade", grade } : null;
		}
		case "gone":
			return key.key === " " || key.key === "Enter" ? { kind: "next" } : null;
		case "done":
			return null;
		default: {
			const _exhaustive: never = phase;
			return _exhaustive;
		}
	}
}

export type ReviewScope =
	| { kind: "all"; tags: readonly string[] }
	| { kind: "note"; basename: string };

/** Header title once no card is left: the note's name, the tag filter, or "all notes". */
export function deckTitle(reviewScope: ReviewScope, m: Messages): string {
	switch (reviewScope.kind) {
		case "note":
			return reviewScope.basename;
		case "all":
			return reviewScope.tags.length > 0 ? reviewScope.tags.join(m.tagSeparator) : m.allNotesTitle;
		default: {
			const _exhaustive: never = reviewScope;
			return _exhaustive;
		}
	}
}

/**
 * A review in progress. It outlives the modal: the pencil closes the modal to
 * edit the note, and the same session reopens on "Back to review".
 */
export type ReviewSession = {
	/** queue[0] is the current card. */
	queue: Card[];
	/** Keys ever queued, so a card is never added twice. */
	readonly seen: Set<RecordKey>;
	/** Ratings saved in this session. */
	reviewed: number;
	readonly scope: ReviewScope;
	/** Successful ratings, oldest first. Pop to undo the last one. */
	undo: ReviewCheckpoint[];
};

/** Snapshot taken just before a rating is saved, enough to restore session and records. */
export type ReviewCheckpoint = {
	queue: Card[];
	reviewed: number;
	seen: RecordKey[];
	states: States;
	newToday: { day: string; count: number };
	/** The review-log.jsonl line written for this rating, including its trailing newline. */
	logLine: string;
};

export type ReviewData = {
	states: States;
	newToday: { day: string; count: number };
};

/** Copies the session and saved records as they are now (queue[0] should already be the rated card). */
export function captureCheckpoint(session: ReviewSession, data: ReviewData, logLine: string): ReviewCheckpoint {
	return {
		queue: session.queue.slice(),
		reviewed: session.reviewed,
		seen: [...session.seen],
		states: { ...data.states },
		newToday: { ...data.newToday },
		logLine,
	};
}

/**
 * Records a successful rating in the session: the card leaves the front, and
 * if it is still in a (re)learning step it is appended for later in this session.
 */
function applyGrade(session: ReviewSession, saved: Card, states: Readonly<States>): void {
	session.queue.shift();
	session.reviewed++;
	keysOf(saved).forEach((k) => session.seen.add(k));
	const next = stateOf(saved, states);
	if (next && isShortTerm(next)) session.queue.push(saved);
}

/** Pushes `before`, then applies the grade. `before` must have been captured before records changed, with queue[0] already `saved`. */
export function commitGrade(session: ReviewSession, before: ReviewCheckpoint, saved: Card, states: Readonly<States>): void {
	session.undo.push(before);
	applyGrade(session, saved, states);
}

/**
 * Restores the last checkpoint: session queue, progress, seen keys, and the
 * saved FSRS records / daily new-card count. Returns the checkpoint so the
 * caller can drop its log line. Null when there is nothing to undo.
 */
export function revertGrade(session: ReviewSession, data: ReviewData): ReviewCheckpoint | null {
	const cp = session.undo.pop();
	if (!cp) return null;
	session.queue = cp.queue.slice();
	session.reviewed = cp.reviewed;
	session.seen.clear();
	for (const k of cp.seen) session.seen.add(k);
	data.states = { ...cp.states };
	data.newToday = { ...cp.newToday };
	return cp;
}

/**
 * Header label for the card on screen: the note's tags, each cut to its last
 * segment (work/english → english), deduplicated, joined with ", ". When review-all
 * has target tags, only the note's tags matching them count (a/b matches a).
 * With no tag left, the note's name.
 */
export function deckLabel(args: { noteTags: readonly string[]; scope: ReviewScope; basename: string }): string {
	const targets = args.scope.kind === "all" ? args.scope.tags : [];
	const names: string[] = [];
	for (const raw of args.noteTags) {
		const tag = raw.replace(/^#+/, "");
		if (tag === "") continue;
		if (targets.length > 0 && !targets.some((w) => tagMatches(tag, w))) continue;
		const last = tag.slice(tag.lastIndexOf("/") + 1);
		if (last !== "" && !names.includes(last)) names.push(last);
	}
	return names.length > 0 ? names.join(", ") : args.basename;
}

/** The note name shown under the header: the file name without folders or .md (TFile.basename). */
export function noteCaption(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return name.replace(/\.md$/i, "");
}

/**
 * Progress shown as n/N.
 * n is ratings already saved in this session, plus the card on screen.
 * N is n plus the cards waiting after it, including ones requeued for a
 * learning step and ones added while editing. So N can grow mid-session.
 * When nothing remains, n and N are both the number of ratings saved.
 */
export function sessionProgress(args: { reviewed: number; remaining: number }): { current: number; total: number } {
	const reviewed = Math.max(0, args.reviewed);
	const remaining = Math.max(0, args.remaining);
	if (remaining === 0) return { current: reviewed, total: reviewed };
	return { current: reviewed + 1, total: reviewed + remaining };
}
