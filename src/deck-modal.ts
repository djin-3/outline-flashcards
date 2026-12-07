// "Review all notes" first step: choose All or one tag. Tapping a row starts it.
// Nested tags start collapsed; the chevron opens them without starting a review.
import { App, Modal, Platform, setIcon } from "obsidian";
import type { IndexProgress } from "./card-index";
import { type DeckRow, parentTags, visibleDeckRows } from "./decks";
import type { Messages } from "./i18n";

export type DeckChoice = { row: DeckRow; due: number };

type DeckView =
	| { kind: "loading"; progress?: IndexProgress }
	| { kind: "rows"; rows: readonly DeckChoice[] }
	| { kind: "error"; message: string };

export class DeckModal extends Modal {
	private expanded: Set<string>;
	private listEl: HTMLElement | null = null;
	private view: DeckView;
	private phase: "new" | "open" | "closed" = "new";

	constructor(
		app: App,
		private readonly m: Messages,
		rows: readonly DeckChoice[] | "loading",
		expanded: readonly string[],
		private readonly onPick: (row: DeckRow) => void,
		private readonly onExpanded: (tags: string[]) => void,
	) {
		super(app);
		this.expanded = new Set(expanded);
		this.view = rows === "loading" ? { kind: "loading" } : { kind: "rows", rows };
	}

	/** True once the user has closed it. Before onOpen it is not dismissed yet. */
	wasDismissed(): boolean {
		return this.phase === "closed";
	}

	setRows(rows: readonly DeckChoice[]) {
		this.view = { kind: "rows", rows };
		if (this.phase === "open") this.render();
	}

	setProgress(progress: IndexProgress) {
		if (this.phase === "closed" || this.view.kind !== "loading") return;
		this.view = { kind: "loading", progress };
		if (this.phase === "open") this.render();
	}

	showError(message: string) {
		this.view = { kind: "error", message };
		if (this.phase === "open") this.render();
	}

	onOpen() {
		this.phase = "open";
		this.modalEl.addClass("outline-flashcards-deck-modal");
		this.containerEl.addClass("outline-flashcards-deck-overlay");
		if (Platform.isPhone) this.containerEl.addClass("outline-flashcards-phone");
		this.titleEl.setText(this.m.deckTitle);
		this.render();
	}

	onClose() {
		this.phase = "closed";
		this.listEl = null;
		this.contentEl.empty();
	}

	private renderLoading(progress: IndexProgress | undefined) {
		this.listEl = null;
		const status = this.contentEl.createDiv({ cls: "outline-flashcards-deck-status" });
		status.createDiv({ cls: "outline-flashcards-deck-loading", text: this.m.deckLoading });
		if (!progress) return;
		const track = status.createDiv({
			cls: "outline-flashcards-deck-progress",
			attr: {
				role: "progressbar",
				"aria-valuemin": "0",
				"aria-valuemax": String(progress.total),
				"aria-valuenow": String(progress.read),
				"aria-label": this.m.deckLoading,
			},
		});
		const bar = track.createDiv({ cls: "outline-flashcards-deck-progress-bar" });
		const percent = progress.total > 0 ? Math.min(100, (100 * progress.read) / progress.total) : 0;
		bar.style.width = `${percent}%`;
	}

	private persist() {
		this.onExpanded([...this.expanded]);
	}

	private render() {
		const scroll = this.listEl?.scrollTop ?? 0;
		this.contentEl.empty();
		if (this.view.kind === "loading") {
			this.renderLoading(this.view.progress);
			return;
		}
		if (this.view.kind === "error") {
			this.listEl = null;
			this.contentEl.createDiv({ cls: "outline-flashcards-deck-status is-error", text: this.view.message });
			return;
		}
		const rows = this.view.rows;
		const all = rows.map((r) => r.row);
		const parents = parentTags(all);

		const allChoice = rows.find((r) => r.row.tag === null);
		if (allChoice) this.renderAll(allChoice);

		if (parents.length > 0) {
			const bar = this.contentEl.createDiv({ cls: "outline-flashcards-deck-toolbar" });
			const openAll = bar.createEl("button", { text: this.m.deckOpenAll, cls: "outline-flashcards-deck-tool", attr: { type: "button" } });
			const closeAll = bar.createEl("button", { text: this.m.deckCloseAll, cls: "outline-flashcards-deck-tool", attr: { type: "button" } });
			openAll.addEventListener("click", () => {
				this.expanded = new Set(parents);
				this.persist();
				this.render();
			});
			closeAll.addEventListener("click", () => {
				this.expanded.clear();
				this.persist();
				this.render();
			});
		}

		const list = this.contentEl.createDiv({ cls: "outline-flashcards-deck-list" });
		this.listEl = list;
		const parentSet = new Set(parents);
		for (const row of visibleDeckRows(all, this.expanded)) {
			if (row.tag === null) continue;
			const choice = rows.find((r) => r.row.tag === row.tag);
			if (choice) this.renderTag(list, choice, parentSet.has(row.tag));
		}
		list.scrollTop = scroll;
	}

	private renderAll(choice: DeckChoice) {
		// The whole row is a button: click, tap, and Enter/Space all start the
		// review. No pointerdown preventDefault, so a tap is not swallowed.
		const card = this.contentEl.createEl("button", {
			cls: "outline-flashcards-deck-all",
			attr: { type: "button" },
		});
		if (choice.due === 0) card.addClass("is-empty");
		const text = card.createDiv({ cls: "outline-flashcards-deck-all-text" });
		text.createDiv({ cls: "outline-flashcards-deck-all-name", text: choice.row.name });
		text.createDiv({ cls: "outline-flashcards-deck-all-hint", text: this.m.deckAllHint });
		this.addCount(card, choice.due, choice.row.cards.length);
		card.addEventListener("click", () => this.pick(choice.row));
	}

	private renderTag(list: HTMLElement, choice: DeckChoice, branch: boolean) {
		const row = choice.row;
		const item = list.createDiv({ cls: "outline-flashcards-deck-row" });
		if (choice.due === 0) item.addClass("is-empty");
		item.style.setProperty("--outline-flashcards-depth", String(row.depth));

		if (branch) {
			const open = this.expanded.has(row.tag!);
			const toggle = item.createEl("button", {
				cls: "clickable-icon outline-flashcards-deck-toggle",
				attr: { "aria-label": open ? this.m.deckClose : this.m.deckOpen, "aria-expanded": open ? "true" : "false" },
			});
			setIcon(toggle, open ? "chevron-down" : "chevron-right");
			toggle.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				if (open) this.expanded.delete(row.tag!);
				else this.expanded.add(row.tag!);
				this.persist();
				this.render();
			});
		} else {
			item.createDiv({ cls: "outline-flashcards-deck-spacer" });
		}

		const pick = item.createEl("button", { cls: "outline-flashcards-deck-pick" });
		pick.createSpan({ cls: "outline-flashcards-deck-name", text: row.name });
		this.addCount(pick, choice.due, row.cards.length);
		pick.addEventListener("click", () => this.pick(row));
	}

	private addCount(el: HTMLElement, due: number, total: number) {
		const count = el.createSpan({ cls: "outline-flashcards-deck-count", attr: { "aria-label": this.m.deckCountLabel(due, total) } });
		count.createSpan({ cls: "outline-flashcards-deck-due", text: String(due) });
		count.createSpan({ text: ` / ${total}` });
	}

	private pick(row: DeckRow) {
		this.close();
		this.onPick(row);
	}
}
