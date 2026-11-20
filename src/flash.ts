// A short highlight on the card's line after the pencil opens the note.
// Visual only: a CodeMirror line decoration, never a change to the note.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

const FLASH_MS = 1500;
const setFlash = StateEffect.define<number | null>();
const flashLine = Decoration.line({ class: "outline-flashcards-flash" });

/** Register with Plugin.registerEditorExtension. */
export const flashField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(deco, tr) {
		let next = deco.map(tr.changes);
		for (const e of tr.effects) {
			if (!e.is(setFlash)) continue;
			next = e.value === null ? Decoration.none : Decoration.set([flashLine.range(e.value)]);
		}
		return next;
	},
	provide: (f) => EditorView.decorations.from(f),
});

/**
 * Highlights 0-based `line` in the editor for FLASH_MS. `editorCm` is
 * Obsidian's undocumented Editor.cm; anything else (Reading view) is ignored.
 */
export function flash(editorCm: unknown, line: number) {
	if (!(editorCm instanceof EditorView)) return;
	const view = editorCm;
	if (line < 0 || line >= view.state.doc.lines) return;
	view.dispatch({ effects: setFlash.of(view.state.doc.line(line + 1).from) });
	window.setTimeout(() => {
		// The editor may have been closed meanwhile.
		if (view.dom.isConnected) view.dispatch({ effects: setFlash.of(null) });
	}, FLASH_MS);
}
