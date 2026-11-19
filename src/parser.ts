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
	/** Only a `%%comment%%`: like blank, but not shown in answers. */
	| { kind: "hidden"; raw: string }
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

export const DEFAULT_MARKER = ";;";

/**
 * Removes Obsidian `%%comments%%` from one line. `inComment` carries an open
 * multi-line comment across lines. `%%` inside inline code is not a comment.
 */
function stripComments(raw: string, inComment: boolean): { visible: string; inComment: boolean } {
	let visible = "";
	let i = 0;
	while (i < raw.length) {
		if (inComment) {
			const close = raw.indexOf("%%", i);
			if (close < 0) return { visible, inComment };
			i = close + 2;
			inComment = false;
			continue;
		}
		if (raw[i] === "`") {
			const run = /^`+/.exec(raw.slice(i))?.[0] ?? "`";
			const close = raw.indexOf(run, i + run.length);
			if (close >= 0) {
				visible += raw.slice(i, close + run.length);
				i = close + run.length;
				continue;
			}
		}
		if (raw.startsWith("%%", i)) {
			inComment = true;
			i += 2;
			continue;
		}
		visible += raw[i];
		i++;
	}
	return { visible, inComment };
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
	let inComment = false;
	for (const source of lines.slice(start)) {
		const fenceMatch = FENCE.exec(source);
		if (fence !== null) {
			out.push({ kind: "code", indent: indentOf(source), raw: source });
			if (fenceMatch?.[1] === fence) fence = null;
			continue;
		}
		if (!inComment && fenceMatch?.[1] !== undefined) {
			fence = fenceMatch[1];
			out.push({ kind: "code", indent: indentOf(source), raw: source });
			continue;
		}
		const stripped = stripComments(source, inComment);
		inComment = stripped.inComment;
		const raw = stripped.visible;
		if (raw.trim() === "") {
			out.push({ kind: source.trim() === "" ? "blank" : "hidden", raw });
			continue;
		}
		const item = ITEM.exec(raw);
		if (item) out.push({ kind: "item", indent: indentOf(raw), text: item[2] ?? "", raw });
		else out.push({ kind: "text", indent: indentOf(raw), raw });
	}
	return out;
}

const ASCII_WORD = /[A-Za-z0-9_]/;

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces inline code spans with spaces so their contents are never markers. */
function maskInlineCode(text: string): string {
	return text.replace(/(`+)[^`]*?\1/g, (m) => " ".repeat(m.length));
}

/**
 * Finds the marker outside inline code. A marker between ASCII word chars
 * (`std::vector`, `a;;b`) or directly repeated (`:::`, `;;;`) is not a marker.
 */
function markerIndex(text: string, marker: string): number {
	const masked = maskInlineCode(text);
	const first = marker[0] ?? "";
	const last = marker[marker.length - 1] ?? "";
	for (const m of masked.matchAll(new RegExp(escapeRegExp(marker), "g"))) {
		const at = m.index;
		const before = masked[at - 1] ?? "";
		const after = masked[at + marker.length] ?? "";
		if (before === last || after === first) continue;
		if (ASCII_WORD.test(before) && ASCII_WORD.test(after)) continue;
		return at;
	}
	return -1;
}

type Split = { question: string; inline: string };

function splitCard(text: string, marker: string): Split | null {
	const at = markerIndex(text, marker);
	if (at < 0) return null;
	const question = text.slice(0, at).trim();
	if (question === "") return null;
	return { question, inline: text.slice(at + marker.length).trim() };
}

/** Item text as shown inside a parent's answer: the marker is removed. */
function displayItem(raw: string, marker: string): string {
	const m = ITEM.exec(raw);
	const text = m?.[2];
	if (text === undefined) return raw;
	const split = splitCard(text, marker);
	if (!split) return raw;
	const shown = split.inline === "" ? split.question : `${split.question} → ${split.inline}`;
	return raw.slice(0, raw.length - text.length) + shown;
}

type BodyLine = Exclude<Line, { kind: "hidden" }>;

/** Lines after `index` that are nested deeper than it (its subtree), comments dropped. */
function subtree(lines: Line[], index: number, indent: number): BodyLine[] {
	const body: BodyLine[] = [];
	for (let i = index + 1; i < lines.length; i++) {
		const line = lines[i];
		if (line === undefined) break;
		if (line.kind === "hidden") continue;
		if (line.kind !== "blank" && line.indent <= indent) break;
		body.push(line);
	}
	while (body.at(-1)?.kind === "blank") body.pop();
	return body;
}

function renderSubtree(body: BodyLine[], marker: string): string {
	const indents = body.flatMap((l) => (l.kind === "blank" ? [] : [l.indent]));
	const min = Math.min(...indents);
	return body
		.map((l) => {
			if (l.kind === "blank") return "";
			const shown = l.kind === "item" ? displayItem(l.raw, marker) : l.raw;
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
 * Parses outline cards from one note (`marker` defaults to `;;`).
 * - `- Q ;; A` → answer A.
 * - `- Q ;;` → answer is the item's whole subtree (markers stripped).
 * Nested items with the marker become their own cards too.
 * Code blocks, frontmatter and `%%comments%%` are ignored.
 * Duplicate questions in one note keep only the first card.
 */
export function parseCards(path: string, source: string, marker: string = DEFAULT_MARKER): Card[] {
	const lines = classify(source);
	const cards: Card[] = [];
	const seen = new Set<CardId>();
	lines.forEach((line, index) => {
		if (line.kind !== "item") return;
		const split = splitCard(line.text, marker);
		if (!split) return;
		let answer = split.inline;
		if (answer === "") {
			const body = subtree(lines, index, line.indent);
			if (body.length === 0) return;
			answer = renderSubtree(body, marker);
		}
		const id = cardId(path, split.question);
		if (seen.has(id)) return;
		seen.add(id);
		cards.push({ id, path, question: split.question, answer, line: index });
	});
	return cards;
}
