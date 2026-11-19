// Pure outline parser: no Obsidian imports, so it runs under node tests.

export type CardId = string & { readonly __brand: "CardId" };

export type Card = {
	id: CardId;
	path: string;
	question: string;
	answer: string;
	/** 0-based line of the question in the note. */
	line: number;
};

type Line =
	| { kind: "item"; indent: number; text: string; raw: string }
	| { kind: "text"; indent: number; raw: string }
	| { kind: "blank"; raw: string }
	| { kind: "code"; indent: number; raw: string };

const TAB_WIDTH = 4;
const ITEM = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(.*)$/;
const FENCE = /^[ \t]*(```|~~~)/;

function indentOf(raw: string): number {
	let col = 0;
	for (const ch of raw) {
		if (ch === " ") col += 1;
		else if (ch === "\t") col += TAB_WIDTH - (col % TAB_WIDTH);
		else break;
	}
	return col;
}

function classify(source: string): Line[] {
	const lines = source.split(/\r?\n/);
	let start = 0;
	// Skip YAML frontmatter.
	if (lines[0] === "---") {
		const end = lines.indexOf("---", 1);
		if (end > 0) start = end + 1;
	}
	const out: Line[] = lines.slice(0, start).map((raw) => ({ kind: "blank", raw }));
	let fence: string | null = null;
	for (const raw of lines.slice(start)) {
		const fenceMatch = FENCE.exec(raw);
		if (fence !== null) {
			out.push({ kind: "code", indent: indentOf(raw), raw });
			if (fenceMatch?.[1] === fence) fence = null;
			continue;
		}
		if (fenceMatch?.[1] !== undefined) {
			fence = fenceMatch[1];
			out.push({ kind: "code", indent: indentOf(raw), raw });
			continue;
		}
		if (raw.trim() === "") {
			out.push({ kind: "blank", raw });
			continue;
		}
		const item = ITEM.exec(raw);
		if (item) out.push({ kind: "item", indent: indentOf(raw), text: item[2] ?? "", raw });
		else out.push({ kind: "text", indent: indentOf(raw), raw });
	}
	return out;
}

/**
 * Finds the `::` marker outside inline code. `std::vector` style
 * (ASCII word chars on both sides) and `:::` are not markers.
 */
function markerIndex(text: string): number {
	let inCode = false;
	for (let i = 0; i < text.length - 1; i++) {
		const ch = text[i];
		if (ch === "`") inCode = !inCode;
		if (inCode || ch !== ":" || text[i + 1] !== ":") continue;
		const before = text[i - 1] ?? "";
		const after = text[i + 2] ?? "";
		if (before === ":" || after === ":") continue;
		if (/\w/.test(before) && /\w/.test(after)) continue;
		return i;
	}
	return -1;
}

type Split = { question: string; inline: string };

function splitCard(text: string): Split | null {
	const at = markerIndex(text);
	if (at < 0) return null;
	const question = text.slice(0, at).trim();
	if (question === "") return null;
	return { question, inline: text.slice(at + 2).trim() };
}

/** Item text as shown inside a parent's answer: the marker is removed. */
function displayItem(raw: string): string {
	const m = ITEM.exec(raw);
	const text = m?.[2];
	if (text === undefined) return raw;
	const split = splitCard(text);
	if (!split) return raw;
	const shown = split.inline === "" ? split.question : `${split.question} → ${split.inline}`;
	return raw.slice(0, raw.length - text.length) + shown;
}

/** Lines after `index` that are nested deeper than it (its subtree). */
function subtree(lines: Line[], index: number, indent: number): Line[] {
	const body: Line[] = [];
	for (let i = index + 1; i < lines.length; i++) {
		const line = lines[i];
		if (line === undefined) break;
		if (line.kind !== "blank" && line.indent <= indent) break;
		body.push(line);
	}
	while (body.at(-1)?.kind === "blank") body.pop();
	return body;
}

function renderSubtree(body: Line[]): string {
	const indents = body.flatMap((l) => (l.kind === "blank" ? [] : [l.indent]));
	const min = Math.min(...indents);
	return body
		.map((l) => {
			if (l.kind === "blank") return "";
			const shown = l.kind === "item" ? displayItem(l.raw) : l.raw;
			return dedent(shown, min);
		})
		.join("\n");
}

function dedent(raw: string, cols: number): string {
	let col = 0;
	let i = 0;
	while (i < raw.length && col < cols) {
		const ch = raw[i];
		if (ch === " ") col += 1;
		else if (ch === "\t") col += TAB_WIDTH - (col % TAB_WIDTH);
		else break;
		i++;
	}
	return raw.slice(i);
}

export function normalizeQuestion(question: string): string {
	return question.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** cyrb53: small, fast, 53-bit string hash. Stable across platforms. */
export function hash(text: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function cardId(path: string, question: string): CardId {
	return `${path}#${hash(normalizeQuestion(question))}` as CardId;
}

/** Returns the path part of a card id (ids are `path#hash`). */
export function pathOfId(id: CardId): string {
	return id.slice(0, id.lastIndexOf("#"));
}

/**
 * Parses outline cards from one note.
 * - `- Q :: A` → answer A.
 * - `- Q ::` → answer is the item's whole subtree (markers stripped).
 * Nested items with `::` become their own cards too.
 * Duplicate questions in one note keep only the first card.
 */
export function parseCards(path: string, source: string): Card[] {
	const lines = classify(source);
	const cards: Card[] = [];
	const seen = new Set<CardId>();
	lines.forEach((line, index) => {
		if (line.kind !== "item") return;
		const split = splitCard(line.text);
		if (!split) return;
		let answer = split.inline;
		if (answer === "") {
			const body = subtree(lines, index, line.indent);
			if (body.length === 0) return;
			answer = renderSubtree(body);
		}
		const id = cardId(path, split.question);
		if (seen.has(id)) return;
		seen.add(id);
		cards.push({ id, path, question: split.question, answer, line: index });
	});
	return cards;
}
