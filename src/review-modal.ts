// The review screen: a fixed-size modal over the current view, like Spaced Repetition.
// The pencil pauses the session and opens the card in the note; see main.ts.
import { App, Component, MarkdownRenderer, Modal, Notice, Platform, setIcon } from "obsidian";
import type OutlineFlashcards from "./main";
import { stateOf } from "./records";
import { GRADES, type Grade, isShortTerm, previewLabel } from "./schedule";
import {
	type Phase,
	type ReviewSession,
	deckLabel,
	deckTitle,
	keyAction,
	keysOf,
	noteCaption,
	refreshQueue,
	sessionProgress,
} from "./session";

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

export class ReviewModal extends Modal {
	private phase: Phase;
	/** Guards against double clicks while a rating or note write is in flight. */
	private busy = false;
	private renderer: Component | null = null;
	private closeButton: HTMLElement | null = null;
	private closeObserver: MutationObserver | null = null;

	constructor(
		app: App,
		private readonly plugin: OutlineFlashcards,
		readonly session: ReviewSession,
	) {
		super(app);
		this.phase = session.queue.length > 0 ? "question" : "done";
	}

	onOpen() {
		this.modalEl.addClass("outline-flashcards-modal");
		this.containerEl.addClass("outline-flashcards-overlay");
		if (Platform.isPhone) this.containerEl.addClass("outline-flashcards-phone");
		this.titleEl.hide();
		// Newer Obsidian wraps the title in .modal-header, which keeps its padding.
		this.modalEl.querySelectorAll<HTMLElement>(".modal-header").forEach((h) => h.hide());
		// One X only: Obsidian's own close button is adopted into the header row
		// instead of being removed (0.7.1 removed it in onOpen, yet desktop still
		// showed two). Any button Obsidian adds later is adopted the same way.
		this.closeObserver = new MutationObserver(() => this.adoptCloseButton());
		this.closeObserver.observe(this.containerEl, { childList: true, subtree: true });
		// Our fallback button has no handler of its own; every close button click lands here.
		this.containerEl.addEventListener(
			"click",
			(event) => {
				if (!(event.target instanceof Element) || !event.target.closest(".modal-close-button")) return;
				event.preventDefault();
				event.stopPropagation();
				this.close();
			},
			true,
		);
		const onKey = (event: KeyboardEvent): boolean => {
			const action = keyAction({ key: event.key, modified: false, inEditable: isEditable(event.target) }, this.phase);
			if (!action) return true;
			if (action.kind === "reveal") this.setPhase("answer");
			else if (action.kind === "next") this.next();
			else void this.grade(action.grade);
			return false;
		};
		for (const key of [" ", "Enter", "1", "2", "3", "4"]) this.scope.register([], key, onKey);
		this.render();
	}

	/**
	 * Keeps exactly one .modal-close-button, sitting in the header's right slot.
	 * Prefers Obsidian's own button; render() makes one only when none exists.
	 */
	private adoptCloseButton() {
		const slot = this.contentEl.querySelector<HTMLElement>(".outline-flashcards-close-slot");
		if (!slot) return;
		const buttons = Array.from(this.containerEl.querySelectorAll<HTMLElement>(".modal-close-button"));
		const native = buttons.find((b) => !b.hasClass("outline-flashcards-own-close"));
		const keep = native ?? buttons[0];
		if (!keep) return;
		for (const b of buttons) if (b !== keep) b.remove();
		this.closeButton = keep;
		if (keep.parentElement !== slot) slot.appendChild(keep);
	}

	private canEdit(): boolean {
		return !this.busy && this.session.queue[0] !== undefined && (this.phase === "question" || this.phase === "answer");
	}

	onClose() {
		this.closeObserver?.disconnect();
		this.closeObserver = null;
		this.renderer?.unload();
		this.renderer = null;
		this.contentEl.empty();
		this.plugin.reviewClosed(this);
	}

	/** Called by the plugin after a note was re-read into the card index. */
	onNoteChanged(path: string, oldPath?: string) {
		if (this.phase === "done") return;
		const s = this.session;
		const before = s.queue[0];
		const r = refreshQueue({
			queue: s.queue,
			path,
			oldPath,
			noteCards: this.plugin.index.cards().filter((c) => c.path === path),
			seen: s.seen,
			states: this.plugin.data.states,
			newRemaining: this.plugin.newRemaining(Date.now()),
		});
		s.queue = r.queue;
		r.added.flatMap(keysOf).forEach((k) => s.seen.add(k));
		if (r.currentGone) this.phase = "gone";
		else if (this.phase === "gone") this.phase = "question";
		if (before?.path === (oldPath ?? path) || r.added.length > 0) this.render();
	}

	private setPhase(phase: Phase) {
		this.phase = phase;
		this.render();
	}

	private next() {
		this.session.queue.shift();
		this.setPhase(this.session.queue.length > 0 ? "question" : "done");
	}

	private async grade(grade: Grade) {
		const s = this.session;
		const card = s.queue[0];
		if (this.busy || this.phase !== "answer" || !card) return;
		this.busy = true;
		try {
			const saved = await this.plugin.recordReview(card, grade);
			s.queue.shift();
			if (saved) {
				s.reviewed++;
				keysOf(saved).forEach((k) => s.seen.add(k));
				// Cards still in FSRS (re)learning steps (always after もう一回) come back this session.
				const next = stateOf(saved, this.plugin.data.states);
				if (next && isShortTerm(next)) s.queue.push(saved);
			}
		} finally {
			this.busy = false;
		}
		this.setPhase(s.queue.length > 0 ? "question" : "done");
	}

	/** Pauses the session and opens the card's line in the note. */
	private async startEdit() {
		const card = this.session.queue[0];
		if (!card || !this.canEdit()) return;
		this.busy = true;
		try {
			if (card.blockId === null) {
				// Without an id an edited question could not be followed, so add one first.
				const r = await this.plugin.assignBlockId(card);
				if (r.kind === "ok") this.session.queue[0] = r.card;
				else new Notice(`Outline Flashcards: ${r.why}ので ID を付けずに開きます。問題文を直すと、今回の復習ではこのカードを追えなくなります`);
			}
		} finally {
			this.busy = false;
		}
		await this.plugin.pauseReview(this);
	}

	private render() {
		const el = this.contentEl;
		el.empty();
		el.addClass("outline-flashcards-layout");
		this.renderer?.unload();
		this.renderer = null;
		this.renderHeader(el);

		const body = el.createDiv({ cls: "outline-flashcards-body" });
		const card = this.session.queue[0];
		if (this.phase === "done" || !card) {
			body.createEl("p", { cls: "outline-flashcards-done", text: `おつかれさま。${this.session.reviewed} 回復習しました。` });
			return;
		}

		body.createDiv({ cls: "outline-flashcards-note", text: noteCaption(card.path) });

		if (this.phase === "gone") {
			body.createEl("p", { cls: "outline-flashcards-gone", text: "このカードはノートからなくなりました。" });
			const footer = this.addFooter(el);
			footer.createEl("button", { text: "次へ", cls: "mod-cta" }).addEventListener("click", () => this.next());
			return;
		}

		const renderer = new Component();
		renderer.load();
		this.renderer = renderer;
		const question = body.createDiv({ cls: "outline-flashcards-question" });
		void MarkdownRenderer.render(this.app, card.question, question, card.path, renderer);
		const footer = this.addFooter(el);
		if (this.phase === "question") {
			footer.createEl("button", { text: "答えを見る", cls: "mod-cta outline-flashcards-reveal" }).addEventListener("click", () => this.setPhase("answer"));
		} else {
			const answer = body.createDiv({ cls: "outline-flashcards-answer" });
			void MarkdownRenderer.render(this.app, card.answer, answer, card.path, renderer);
			const now = Date.now();
			const prev = stateOf(card, this.plugin.data.states);
			const row = footer.createDiv({ cls: "outline-flashcards-actions" });
			for (const grade of GRADES) {
				const btn = row.createEl("button", { cls: `outline-flashcards-grade is-${grade}` });
				btn.createDiv({ text: GRADE_LABELS[grade] });
				btn.createDiv({ cls: "outline-flashcards-interval", text: previewLabel(prev, grade, now) });
				btn.addEventListener("click", () => void this.grade(grade));
			}
		}
	}

	private addFooter(el: HTMLElement): HTMLElement {
		return el.createDiv({ cls: "outline-flashcards-footer" });
	}

	private renderHeader(el: HTMLElement) {
		const s = this.session;
		const header = el.createDiv({ cls: "outline-flashcards-header" });
		const edit = header.createDiv({ cls: "clickable-icon outline-flashcards-edit", attr: { "aria-label": "ノートで編集" } });
		setIcon(edit, "pencil");
		if (this.canEdit()) edit.addEventListener("click", () => void this.startEdit());
		else edit.addClass("is-disabled");

		const card = this.phase === "done" ? undefined : s.queue[0];
		const label = card
			? deckLabel({ noteTags: this.plugin.noteTags(card.path), scope: s.scope, basename: noteCaption(card.path) })
			: deckTitle(s.scope);
		const status = header.createDiv({ cls: "outline-flashcards-status" });
		status.createSpan({ cls: "outline-flashcards-deck", text: label });
		const remaining = card ? s.queue.length : 0;
		const { current, total } = sessionProgress({ reviewed: s.reviewed, remaining });
		status.createSpan({ cls: "outline-flashcards-progress", text: `${current}/${total}` });

		const slot = header.createDiv({ cls: "outline-flashcards-close-slot" });
		if (this.closeButton) slot.appendChild(this.closeButton);
		else if (!this.containerEl.querySelector(".modal-close-button")) {
			const own = slot.createDiv({ cls: "modal-close-button outline-flashcards-own-close", attr: { "aria-label": "閉じる" } });
			setIcon(own, "x");
		}
		this.adoptCloseButton();
	}
}
