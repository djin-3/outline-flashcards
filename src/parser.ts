// Pure outline parser: no Obsidian imports, so it runs under node tests.

/** Obsidian block id (`^abc123` without the caret). Unique across the vault. */
export type BlockId = string & { readonly __brand: "BlockId" };
/** 0.2-era record key: `path#hash(question)`. Used until a block id is written. */
export type LegacyId = string & { readonly __brand: "LegacyId" };
/** Key into the saved review records. */
export type RecordKey = BlockId | LegacyId;

export type Card = {
	/** Record key: the block id once written, else the legacy id. */
	key: RecordKey;
	blockId: BlockId | null;
	legacyId: LegacyId;
	path: string;
	question: string;
	answer: string;
	/** 0-based line of the question in the note. */
	line: number;
	/** Indent column of the question item (tab = 4). */
	indent: number;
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

export function indentOf(raw: string): number {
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

const BLOCK_ID = /\s\^([A-Za-z0-9-]+)\s*$/;
const BLOCK_ID_CHARS = /^[A-Za-z0-9-]+$/;

export function isBlockId(text: string): text is BlockId {
	return BLOCK_ID_CHARS.test(text);
}

/** Splits a trailing ` ^id` off a line's text. */
function takeBlockId(text: string): { text: string; blockId: BlockId | null } {
	const m = BLOCK_ID.exec(text);
	const id = m?.[1];
	if (m === null || id === undefined || !isBlockId(id)) return { text, blockId: null };
	return { text: text.slice(0, m.index), blockId: id };
}

type Split = { question: string; inline: string };

function splitCard(text: string, marker: string): Split | null {
	const at = markerIndex(text, marker);
	if (at < 0) return null;
	const question = text.slice(0, at).trim();
	if (question === "") return null;
	return { question, inline: text.slice(at + marker.length).trim() };
}

/** A line as shown inside a parent's answer: block id and marker removed. */
function displayLine(line: Exclude<BodyLine, { kind: "blank" }>, marker: string): string {
	if (line.kind === "code") return line.raw;
	const raw = takeBlockId(line.raw).text;
	if (line.kind === "text") return raw;
	const text = ITEM.exec(raw)?.[2];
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

/**
 * Keeps only the first level of a subtree: the shallowest items and the text
 * or code that belongs to them. Deeper items are answers of their own cards.
 */
function firstLevel(body: BodyLine[]): BodyLine[] {
	const min = Math.min(...body.flatMap((l) => (l.kind === "item" ? [l.indent] : [])));
	if (!Number.isFinite(min)) return body;
	const out: BodyLine[] = [];
	let keep = true;
	for (const l of body) {
		if (l.kind === "item") keep = l.indent <= min;
		if (keep) out.push(l);
	}
	while (out.at(-1)?.kind === "blank") out.pop();
	while (out[0]?.kind === "blank") out.shift();
	return out;
}

function renderSubtree(body: BodyLine[], marker: string): string {
	const indents = body.flatMap((l) => (l.kind === "blank" ? [] : [l.indent]));
	const min = Math.min(...indents);
	return body
		.map((l) => {
			if (l.kind === "blank") return "";
			return dedent(displayLine(l, marker), min);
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

export function legacyId(path: string, question: string): LegacyId {
	return `${path}#${hash(normalizeQuestion(question))}` as LegacyId;
}

/** Legacy ids contain `#`; block ids never do. */
export function isLegacyKey(key: string): boolean {
	return key.includes("#");
}

/** Path part of a legacy id. */
export function pathOfLegacyId(id: LegacyId): string {
	return id.slice(0, id.lastIndexOf("#"));
}

/** Every card item in a note, before any de-duplication. */
type Found = { line: number; indent: number; question: string; inline: string; blockId: BlockId | null };

function findCards(lines: Line[], marker: string): Found[] {
	const found: Found[] = [];
	lines.forEach((line, index) => {
		if (line.kind !== "item") return;
		const { text, blockId } = takeBlockId(line.text);
		const split = splitCard(text, marker);
		if (split) found.push({ line: index, indent: line.indent, blockId, ...split });
	});
	return found;
}

/**
 * Parses outline cards from one note (`marker` defaults to `;;`).
 * - `- Q ;; A` → answer A.
 * - `- Q ;;` → answer is the item's direct children only (markers and block ids
 *   stripped); deeper items show up as the answer of their own card.
 * - A trailing ` ^id` is the card's block id and is not part of Q or A.
 * Nested items with the marker become their own cards too.
 * Code blocks, frontmatter and `%%comments%%` are ignored.
 * Within a note, a repeated block id, or a repeated question with no block id,
 * keeps only the first card.
 */
export function parseCards(path: string, source: string, marker: string = DEFAULT_MARKER): Card[] {
	const lines = classify(source);
	const cards: Card[] = [];
	const seen = new Set<RecordKey>();
	for (const f of findCards(lines, marker)) {
		let answer = f.inline;
		if (answer === "") {
			const body = subtree(lines, f.line, f.indent);
			if (body.length === 0) continue;
			answer = renderSubtree(firstLevel(body), marker);
		}
		const legacy = legacyId(path, f.question);
		const key: RecordKey = f.blockId ?? legacy;
		if (seen.has(key)) continue;
		seen.add(key);
		cards.push({ key, blockId: f.blockId, legacyId: legacy, path, question: f.question, answer, line: f.line, indent: f.indent });
	}
	return cards;
}

export type AppendResult =
	| { kind: "added"; content: string; blockId: BlockId }
	| { kind: "existing"; blockId: BlockId }
	| { kind: "notFound" }
	| { kind: "ambiguous" };

/**
 * Gives the card with this question and indent a block id by appending
 * ` ^id` to the end of its line. Nothing else in `content` changes.
 * The line is looked up again in `content`, so shifted line numbers are fine.
 * If the line already ends with a block id, that id is returned instead.
 */
export function appendBlockId(args: {
	content: string;
	question: string;
	indent: number;
	marker: string;
	newId: BlockId;
}): AppendResult {
	const { content, marker, newId } = args;
	const wanted = normalizeQuestion(args.question);
	const matches = findCards(classify(content), marker).filter(
		(f) => f.indent === args.indent && normalizeQuestion(f.question) === wanted,
	);
	const [target] = matches;
	if (target === undefined) return { kind: "notFound" };
	if (matches.length > 1) return { kind: "ambiguous" };
	if (target.blockId !== null) return { kind: "existing", blockId: target.blockId };

	const lines = content.split("\n");
	const raw = lines[target.line];
	if (raw === undefined) return { kind: "notFound" };
	const cr = raw.endsWith("\r") ? "\r" : "";
	lines[target.line] = `${raw.slice(0, raw.length - cr.length)} ^${newId}${cr}`;
	const next = lines.join("\n");
	// e.g. a line ending inside an open %% comment: the id would not be read back.
	const check = findCards(classify(next), marker).find((f) => f.line === target.line);
	if (check?.blockId !== newId) return { kind: "notFound" };
	return { kind: "added", content: next, blockId: newId };
}

/** All `^id`s that appear anywhere in a note (to avoid collisions). */
export function blockIdsIn(content: string): Set<string> {
	return new Set(Array.from(content.matchAll(/\^([A-Za-z0-9-]+)/g), (m) => m[1] ?? ""));
}

/**
 * Vault-wide de-duplication: notes in path order, the first card with a block
 * id wins and later copies are dropped. Cards without a block id are kept.
 */
export function dedupeAcrossNotes(notes: ReadonlyMap<string, readonly Card[]>): Card[] {
	const out: Card[] = [];
	const seen = new Set<BlockId>();
	for (const path of [...notes.keys()].sort()) {
		for (const card of notes.get(path) ?? []) {
			if (card.blockId !== null) {
				if (seen.has(card.blockId)) continue;
				seen.add(card.blockId);
			}
			out.push(card);
		}
	}
	return out;
}
