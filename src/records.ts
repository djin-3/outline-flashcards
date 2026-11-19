// Pure helpers over the saved review records. No Obsidian imports.
import { type BlockId, type Card, type LegacyId, type RecordKey, isBlockId, isLegacyKey } from "./parser";
import type { ReviewState } from "./schedule";

export type States = Record<RecordKey, ReviewState>;

export function isRecordKey(key: string): key is RecordKey {
	return isLegacyKey(key) || isBlockId(key);
}

/**
 * The record for a card. A card that already has a block id but was last
 * reviewed under its 0.2 legacy id still finds that record.
 */
export function stateOf(card: Card, states: Readonly<States>): ReviewState | undefined {
	return states[card.key] ?? (card.blockId !== null ? states[card.legacyId] : undefined);
}

/**
 * Stores `next` for a card under `blockId` (or its legacy id while it has
 * none) and moves away any legacy record it replaces.
 */
export function withReview(states: Readonly<States>, card: Card, blockId: BlockId | null, next: ReviewState): States {
	const out: States = { ...states };
	if (blockId !== null) delete out[card.legacyId];
	out[blockId ?? card.legacyId] = next;
	return out;
}

/**
 * Right after a block id is written: moves the card's legacy record to it, so
 * the record survives later edits to the question (which change the legacy id).
 */
export function migrateLegacy(states: Readonly<States>, card: Card, blockId: BlockId): States | null {
	const legacy = states[card.legacyId];
	if (legacy === undefined || states[blockId] !== undefined) return null;
	const out: States = { ...states, [blockId]: legacy };
	delete out[card.legacyId];
	return out;
}

/** Keys that no card in the vault refers to (as block id or legacy id). */
export function unusedKeys(states: Readonly<States>, cards: readonly Card[]): RecordKey[] {
	const used = new Set<RecordKey>();
	for (const card of cards) {
		used.add(card.legacyId);
		if (card.blockId !== null) used.add(card.blockId);
	}
	return Object.keys(states).filter((k): k is RecordKey => isRecordKey(k) && !used.has(k));
}

/** Renames legacy keys of a moved note so their history follows the note. */
export function moveLegacyKeys(states: Readonly<States>, oldPath: string, newPath: string): States | null {
	let moved = false;
	const out: States = {};
	for (const [key, state] of Object.entries(states)) {
		if (!isRecordKey(key)) continue;
		if (isLegacyKey(key) && key.startsWith(`${oldPath}#`) && !key.slice(oldPath.length + 1).includes("#")) {
			out[`${newPath}${key.slice(oldPath.length)}` as LegacyId] = state;
			moved = true;
		} else {
			out[key] = state;
		}
	}
	return moved ? out : null;
}
