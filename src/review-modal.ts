// The review screen: a modal over the current view, like Spaced Repetition.
// Editing a card (its line and everything nested under it) happens inside it.
import { App, Component, MarkdownRenderer, Menu, Modal, Notice, TFile, setIcon } from "obsidian";
import type OutlineFlashcards from "./main";
import type { Card, RecordKey } from "./parser";
import { readSubtree } from "./edit-range";
import { stateOf } from "./records";
import { GRADES, type Grade, type Queue, isShortTerm, previewLabel } from "./schedule";
import { type Phase, keyAction, keysOf, refreshQueue, relocate } from "./session";

const GRADE_LABELS: Record<Grade, string> = {
	again: "もう一回",
	hard: "難しい",
	good: "普通",
	easy: "簡単",
};

function isEditable(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** The in-modal editor: what the note said when it opened, and what is typed now. */
type Editing = { card: Card; shown: string; draft: string };

export class ReviewModal extends Modal {
	/** queue[0] is the card on screen. */
	private queue: Card[];
	private readonly seen = new Set<RecordKey>();
	private reviewed = 0;
	private phase: Phase;
	private editing: Editing | null = null;
	/** Guards against double clicks while a rating or note write is in flight. */
	private busy = false;
	private renderer: Component | null = null;

	constructor(
		app: App,
		private readonly plugin: OutlineFlashcards,
		queue: Queue,
	) {
		super(app);
		this.queue = [...queue.due, ...queue.fresh];
		this.queue.flatMap(keysOf).forEach((k) => this.seen.add(k));
		this.phase = this.queue.length > 0 ? "question" : "done";
	}

	onOpen() {
		this.modalEl.addClass("outline-flashcards-modal");
		// The modal's scope gets keys wherever focus is; typing in the editor is skipped.
		const onKey = (event: KeyboardEvent): boolean => {
			if (this.editing) return true;
			const action = keyAction({ key: event.key, modified: false, inEditable: isEditable(event.target) }, this.phase);
			if (!action) return true;
			if (action.kind === "reveal") this.setPhase("answer");
			else if (action.kind === "next") this.next();
			else void this.grade(action.grade);
			return false;
		};
		for (const key of [" ", "Enter", "1", "2", "3", "4"]) this.scope.register([], key, onKey);
		this.addMoreButton();
		this.render();
	}

	/**
	 * A ⋮ button just left of the modal's X, opening a menu with 編集. CSS places
	 * it for Obsidian's default X; once laid out it is aligned to the real X.
	 */
	private addMoreButton() {
		const more = this.modalEl.createDiv({ cls: "clickable-icon outline-flashcards-more", attr: { "aria-label": "メニュー" } });
		setIcon(more, "more-vertical");
		more.addEventListener("click", (event) => {
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle("編集")
					.setIcon("pencil")
					.setDisabled(!this.canEdit())
					.onClick(() => void this.startEdit()),
			);
			menu.showAtMouseEvent(event);
		});
		const x = this.modalEl.querySelector<HTMLElement>(".modal-close-button");
		window.requestAnimationFrame(() => {
			if (!x || x.offsetParent !== this.modalEl || x.offsetWidth === 0) return;
			const gap = 4;
			more.style.top = `${x.offsetTop + (x.offsetHeight - more.offsetHeight) / 2}px`;
			more.style.right = `${this.modalEl.clientWidth - x.offsetLeft + gap}px`;
		});
	}

	private canEdit(): boolean {
		return !this.busy && this.editing === null && this.queue[0] !== undefined && (this.phase === "question" || this.phase === "answer");
	}

	/** Esc, the X, or a click outside. Unsaved edits block it. */
	close() {
		if (this.editing && this.editing.draft !== this.editing.shown) {
			new Notice("Outline Flashcards: 編集中の内容があります。「保存」か「キャンセル」を押してから閉じてください");
			return;
		}
		super.close();
	}

	/** Closes even with unsaved edits (plugin unload). */
	forceClose() {
		this.editing = null;
		super.close();
	}

	/** The session ends here; ratings are already saved one by one. */
	onClose() {
		this.renderer?.unload();
		this.renderer = null;
		this.contentEl.empty();
		this.plugin.reviewClosed(this);
	}

	/** Called by the plugin after a note was re-read into the card index. */
	onNoteChanged(path: string, oldPath?: string) {
		if (this.phase === "done") return;
		const before = this.queue[0];
		const r = refreshQueue({
			queue: this.queue,
			path,
			oldPath,
			noteCards: this.plugin.index.cards().filter((c) => c.path === path),
			seen: this.seen,
			states: this.plugin.data.states,
			newRemaining: this.plugin.newRemaining(Date.now()),
		});
		this.queue = r.queue;
		r.added.flatMap(keysOf).forEach((k) => this.seen.add(k));
		if (r.currentGone) this.phase = "gone";
		else if (this.phase === "gone") this.phase = "question";
		// The editor keeps its own copy of the card; only the save re-checks the note.
		if (this.editing) return;
		if (before?.path === (oldPath ?? path) || r.added.length > 0) this.render();
	}

	private setPhase(phase: Phase) {
		this.phase = phase;
		this.render();
	}

	private next() {
		this.queue.shift();
		this.setPhase(this.queue.length > 0 ? "question" : "done");
	}

	private async grade(grade: Grade) {
		const card = this.queue[0];
		if (this.busy || this.phase !== "answer" || !card) return;
		this.busy = true;
		try {
			const saved = await this.plugin.recordReview(card, grade);
			this.queue.shift();
			if (saved) {
				this.reviewed++;
				keysOf(saved).forEach((k) => this.seen.add(k));
				// Cards still in FSRS (re)learning steps (always after もう一回) come back this session.
				const next = stateOf(saved, this.plugin.data.states);
				if (next && isShortTerm(next)) this.queue.push(saved);
			}
		} finally {
			this.busy = false;
		}
		this.setPhase(this.queue.length > 0 ? "question" : "done");
	}

	/** Opens the in-modal editor on the card's line and its subtree. */
	private async startEdit() {
		const card = this.queue[0];
		if (!card || !this.canEdit()) return;
		this.busy = true;
		try {
			let target = card;
			if (card.blockId === null) {
				// Without an id an edited question could not be followed, so add one first.
				const r = await this.plugin.assignBlockId(card);
				if (r.kind === "ok") target = r.card;
				else new Notice(`Outline Flashcards: ${r.why}ので ID を付けずに編集します。問題文を直すと、今回の復習ではこのカードを追えなくなります`);
			}
			const file = this.app.vault.getAbstractFileByPath(target.path);
			if (!(file instanceof TFile)) {
				new Notice(`Outline Flashcards: ${target.path} が見つかりません`);
				return;
			}
			const content = await this.app.vault.read(file);
			await this.plugin.index.update(file);
			target = relocate(target, this.plugin.index.cards().filter((c) => c.path === file.path)) ?? target;
			if (this.queue[0] === card) this.queue[0] = target;
			const r = readSubtree({ content, card: target, marker: this.plugin.data.settings.marker });
			if (r.kind === "notFound") {
				new Notice("Outline Flashcards: ノートの中にこのカードの行が見つかりませんでした");
				return;
			}
			this.editing = { card: target, shown: r.text, draft: r.text };
		} finally {
			this.busy = false;
		}
		this.render();
	}

	private async saveEdit() {
		const editing = this.editing;
		if (this.busy || !editing) return;
		this.busy = true;
		try {
			const r = await this.plugin.writeSubtree(editing);
			if (r.kind === "failed") {
				// Keep the editor open so nothing typed is lost.
				new Notice(`Outline Flashcards: ${r.why}ので保存しませんでした。入力した内容は残っています`);
				return;
			}
			this.editing = null;
			const file = this.app.vault.getAbstractFileByPath(editing.card.path);
			if (file instanceof TFile) await this.plugin.index.update(file);
			this.onNoteChanged(editing.card.path);
		} finally {
			this.busy = false;
		}
		this.render();
	}

	private cancelEdit() {
		this.editing = null;
		this.render();
	}

	private render() {
		const el = this.contentEl;
		el.empty();
		this.renderer?.unload();
		this.renderer = null;
		const box = el.createDiv({ cls: "outline-flashcards-card" });
		const card = this.queue[0];
		const actions = () => box.createDiv({ cls: "outline-flashcards-actions" });
		if (this.phase === "done" || !card) {
			box.createEl("p", { cls: "outline-flashcards-done", text: `おつかれさま。${this.reviewed} 回復習しました。` });
			return;
		}
		box.createDiv({ cls: "outline-flashcards-meta", text: `残り ${this.queue.length} 枚 · ${card.path}` });

		if (this.editing) {
			this.renderEditor(box, this.editing);
			return;
		}
		if (this.phase === "gone") {
			box.createEl("p", { cls: "outline-flashcards-gone", text: "このカードはノートからなくなりました。" });
			const row = actions();
			row.createEl("button", { text: "次へ", cls: "mod-cta" }).addEventListener("click", () => this.next());
			return;
		}

		const renderer = new Component();
		renderer.load();
		this.renderer = renderer;
		const question = box.createDiv({ cls: "outline-flashcards-question" });
		void MarkdownRenderer.render(this.app, card.question, question, card.path, renderer);
		const row = actions();
		if (this.phase === "question") {
			row.createEl("button", { text: "答えを見る", cls: "mod-cta" }).addEventListener("click", () => this.setPhase("answer"));
		} else {
			const answer = box.createDiv({ cls: "outline-flashcards-answer" });
			box.insertBefore(answer, row);
			void MarkdownRenderer.render(this.app, card.answer, answer, card.path, renderer);
			const now = Date.now();
			const prev = stateOf(card, this.plugin.data.states);
			for (const grade of GRADES) {
				const btn = row.createEl("button", { cls: `outline-flashcards-grade is-${grade}` });
				btn.createDiv({ text: GRADE_LABELS[grade] });
				btn.createDiv({ cls: "outline-flashcards-interval", text: previewLabel(prev, grade, now) });
				btn.addEventListener("click", () => void this.grade(grade));
			}
		}
	}

	private renderEditor(box: HTMLElement, editing: Editing) {
		box.createDiv({ cls: "outline-flashcards-edit-hint", text: "このカードの行と、その下の階層を直せます。行末の ^ で始まる ID は消さないでください。" });
		const area = box.createEl("textarea", { cls: "outline-flashcards-editor", attr: { spellcheck: "false" } });
		area.value = editing.draft;
		area.rows = Math.min(20, Math.max(6, editing.draft.split("\n").length + 2));
		area.addEventListener("input", () => (editing.draft = area.value));
		area.addEventListener("keydown", (event) => {
			// Tab indents instead of leaving the box, so children can be nested.
			if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
			event.preventDefault();
			const { selectionStart: s, selectionEnd: e, value } = area;
			const lineStart = value.lastIndexOf("\n", s - 1) + 1;
			if (event.shiftKey) {
				if (value[lineStart] !== "\t") return;
				area.value = value.slice(0, lineStart) + value.slice(lineStart + 1);
				area.setSelectionRange(Math.max(lineStart, s - 1), Math.max(lineStart, e - 1));
			} else {
				area.value = value.slice(0, s) + "\t" + value.slice(e);
				area.setSelectionRange(s + 1, s + 1);
			}
			editing.draft = area.value;
		});
		const row = box.createDiv({ cls: "outline-flashcards-actions" });
		row.createEl("button", { text: "保存", cls: "mod-cta" }).addEventListener("click", () => void this.saveEdit());
		row.createEl("button", { text: "キャンセル" }).addEventListener("click", () => this.cancelEdit());
		area.focus();
	}
}
