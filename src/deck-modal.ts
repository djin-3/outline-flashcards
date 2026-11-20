// 全ノートを復習 first step: choose 全タグ or one tag. Tapping a row starts it.
import { App, Modal } from "obsidian";
import type { DeckRow } from "./decks";

export class DeckModal extends Modal {
	constructor(
		app: App,
		private readonly rows: readonly { row: DeckRow; due: number }[],
		private readonly onPick: (row: DeckRow) => void,
	) {
		super(app);
	}

	onOpen() {
		this.modalEl.addClass("outline-flashcards-deck-modal");
		this.titleEl.setText("復習するタグ");
		const list = this.contentEl.createDiv({ cls: "outline-flashcards-deck-list" });
		for (const { row, due } of this.rows) {
			const item = list.createEl("button", { cls: "outline-flashcards-deck-row" });
			if (due === 0) item.addClass("is-empty");
			item.style.setProperty("--outline-flashcards-depth", String(row.depth));
			const label = item.createSpan({ cls: "outline-flashcards-deck-label" });
			if (row.parent) label.createSpan({ cls: "outline-flashcards-deck-parent", text: row.parent });
			label.createSpan({ cls: "outline-flashcards-deck-name", text: row.name });
			item.createSpan({ cls: "outline-flashcards-deck-count", text: `${due} / ${row.cards.length}` });
			item.addEventListener("click", () => {
				this.close();
				this.onPick(row);
			});
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}
