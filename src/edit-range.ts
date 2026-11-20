// Pure logic for editing a card in place: the card line plus every line nested
// under it (its subtree). No Obsidian imports.
import { type Card, indentOf, parseCards } from "./parser";
import { relocate } from "./session";

/** Lines [start, end) of a note: a card line and its subtree. */
export type Span = { start: number; end: number };

const isBlank = (line: string) => line.trim() === "";

/**
 * The card line at `line` and the following lines indented deeper than it.
 * Blank lines inside count; blank lines at the end do not. `lines` have no
 * line terminators.
 */
export function subtreeSpan(lines: readonly string[], line: number): Span {
	const indent = indentOf(lines[line] ?? "");
	let end = line + 1;
	for (let i = line + 1; i < lines.length; i++) {
		const text = lines[i] ?? "";
		if (isBlank(text)) continue;
		if (indentOf(text) <= indent) break;
		end = i + 1;
	}
	return { start: line, end };
}

type Located = {
	span: Span;
	/** The span as shown to the user: "\n"-joined, no terminators. */
	text: string;
	/** Character offsets of the span in the note, end excluding its last line break. */
	from: number;
	to: number;
};

/** Finds `card` in the note now (block id, else question) and its subtree. */
function locate(content: string, card: Card, marker: string): Located | null {
	const found = relocate(card, parseCards(card.path, content, marker));
	if (!found) return null;
	const raw = content.split("\n");
	const lines = raw.map((l) => l.replace(/\r$/, ""));
	const span = subtreeSpan(lines, found.line);
	let from = 0;
	for (let i = 0; i < span.start; i++) from += (raw[i] ?? "").length + 1;
	let to = from;
	for (let i = span.start; i < span.end; i++) to += (raw[i] ?? "").length + 1;
	// Stop before the span's last line break (and the file end has none).
	to = Math.min(to - 1, content.length);
	if (content[to - 1] === "\r" && to < content.length) to -= 1;
	return { span, text: lines.slice(span.start, span.end).join("\n"), from, to };
}

export type OpenResult = { kind: "found"; text: string } | { kind: "notFound" };

/** The text to put in the editor for `card`. */
export function readSubtree(args: { content: string; card: Card; marker: string }): OpenResult {
	const at = locate(args.content, args.card, args.marker);
	return at ? { kind: "found", text: at.text } : { kind: "notFound" };
}

export type SaveResult =
	| { kind: "saved"; content: string }
	/** The card line is gone (or its id/question no longer matches). */
	| { kind: "notFound" }
	/** The span differs from what the editor was opened with. */
	| { kind: "changed" };

/**
 * Replaces the card's span with `edited`, but only if the span still reads
 * `shown`. Line endings follow the note (CRLF stays CRLF); the rest of the
 * note is untouched byte for byte. An empty `edited` removes the lines.
 */
export function writeSubtree(args: { content: string; card: Card; marker: string; shown: string; edited: string }): SaveResult {
	const { content } = args;
	const at = locate(content, args.card, args.marker);
	if (!at) return { kind: "notFound" };
	if (at.text !== args.shown.replace(/\r\n/g, "\n")) return { kind: "changed" };
	const eol = content.includes("\r\n") ? "\r\n" : "\n";
	const body = args.edited.replace(/\r\n/g, "\n").replace(/\n+$/, "");
	if (body === "") {
		// Drop the lines with their line break: the following line's start, or the
		// preceding break when the span runs to the end of the note.
		const after = content.slice(at.to);
		const next = after.startsWith("\r\n") ? 2 : after.startsWith("\n") ? 1 : 0;
		const prevBreak = next === 0 && at.from > 0 ? (content.slice(0, at.from).endsWith("\r\n") ? 2 : 1) : 0;
		return { kind: "saved", content: content.slice(0, at.from - prevBreak) + after.slice(next) };
	}
	return { kind: "saved", content: content.slice(0, at.from) + body.replace(/\n/g, eol) + content.slice(at.to) };
}
