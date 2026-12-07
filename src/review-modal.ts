// The review screen: a fixed-size modal over the current view, like Spaced Repetition.
// The pencil pauses the session and opens the card in the note; see main.ts.
import { App, Component, MarkdownRenderer, Modal, Notice, Platform, setIcon } from "obsidian";
import type OutlineFlashcards from "./main";
import { stateOf } from "./records";
import { GRADES, type Grade, gradeName, previewLabel } from "./schedule";
import {
	type Phase,
	type ReviewSession,
	captureCheckpoint,
	commitGrade,
	deckLabel,
	deckTitle,
	keyAction,
	keysOf,
	noteCaption,
	refreshQueue,
	revertGrade,
	sessionProgress,
} from "./session";

function isEditable(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export class ReviewModal extends Modal {
	private phase: Phase;
	/** Guards against double clicks while a rating or note write is in flight. */
	private busy = false;
	private renderer: Component | null = null;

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
		const onKey = (event: KeyboardEvent): boolean => {
			const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
			const action = keyAction({ key: event.key, modified, inEditable: isEditable(event.target) }, this.phase);
			if (!action) return true;
			if (action.kind === "reveal") this.setPhase("answer");
			else if (action.kind === "next") this.next();
			else if (action.kind === "undo") void this.undo();
			else void this.grade(action.grade);
			return false;
		};
		for (const key of [" ", "Enter", "1", "2", "3", "4", "Backspace", "z", "Z"]) this.scope.register([], key, onKey);
		this.scope.register(["Mod"], "z", onKey);
		this.render();
	}

	private canEdit(): boolean {
		return !this.busy && this.session.queue[0] !== undefined && (this.phase === "question" || this.phase === "answer");
	}

	onClose() {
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
		let failed = false;
		try {
			const before = captureCheckpoint(s, this.plugin.data, "");
			const recorded = await this.plugin.recordReview(card, grade);
			if (recorded) {
				s.queue[0] = recorded.card;
				commitGrade(s, { ...before, queue: s.queue.slice(), logLine: recorded.logLine }, recorded.card, this.plugin.data.states);
			} else {
				s.queue.shift();
			}
		} catch (error) {
			// Stay on this card so the rating can be given again.
			failed = true;
			console.error("Outline Flashcards: failed to save a rating", error);
			new Notice(this.plugin.m.saveFailed);
		} finally {
			this.busy = false;
		}
		if (failed) this.render();
		else this.setPhase(s.queue.length > 0 ? "question" : "done");
	}

	/** Undoes the last saved rating and shows that card again, ready to re-grade. */
	private async undo() {
		if (this.busy || this.session.undo.length === 0) return;
		this.busy = true;
		let failed = false;
		try {
			const cp = revertGrade(this.session, this.plugin.data);
			if (cp) await this.plugin.revertReview(cp);
		} catch (error) {
			failed = true;
			console.error("Outline Flashcards: failed to undo a rating", error);
			new Notice(this.plugin.m.saveFailed);
		} finally {
			this.busy = false;
		}
		if (failed) this.render();
		else this.setPhase(this.session.queue.length > 0 ? "answer" : "done");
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
				else new Notice(this.plugin.m.openWithoutId(this.plugin.m.why[r.why]));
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
			body.createEl("p", { cls: "outline-flashcards-done", text: this.plugin.m.reviewDone(this.session.reviewed) });
			return;
		}

		body.createDiv({ cls: "outline-flashcards-note", text: noteCaption(card.path) });

		if (this.phase === "gone") {
			body.createEl("p", { cls: "outline-flashcards-gone", text: this.plugin.m.cardGone });
			const footer = this.addFooter(el);
			footer.createEl("button", { text: this.plugin.m.next, cls: "mod-cta" }).addEventListener("click", () => this.next());
			return;
		}

		const renderer = new Component();
		renderer.load();
		this.renderer = renderer;
		const question = body.createDiv({ cls: "outline-flashcards-question" });
		void MarkdownRenderer.render(this.app, card.question, question, card.path, renderer);
		const footer = this.addFooter(el);
		if (this.phase === "question") {
			footer.createEl("button", { text: this.plugin.m.showAnswer, cls: "mod-cta outline-flashcards-reveal" }).addEventListener("click", () => this.setPhase("answer"));
		} else {
			const answer = body.createDiv({ cls: "outline-flashcards-answer" });
			void MarkdownRenderer.render(this.app, card.answer, answer, card.path, renderer);
			const now = Date.now();
			const prev = stateOf(card, this.plugin.data.states);
			const row = footer.createDiv({ cls: "outline-flashcards-actions" });
			for (const grade of GRADES) {
				const btn = row.createEl("button", { cls: `outline-flashcards-grade is-${grade}` });
				btn.createDiv({ text: gradeName(grade, this.plugin.data.settings.gradeNames, this.plugin.m) });
				btn.createDiv({ cls: "outline-flashcards-interval", text: previewLabel(prev, grade, now, this.plugin.m, this.plugin.data.fsrs.current?.weights) });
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
		const actions = header.createDiv({ cls: "outline-flashcards-header-actions" });
		const undo = actions.createDiv({
			cls: "clickable-icon outline-flashcards-undo",
			attr: { "aria-label": this.plugin.m.undoLabel },
		});
		setIcon(undo, "undo-2");
		if (!this.busy && s.undo.length > 0) undo.addEventListener("click", () => void this.undo());
		else undo.addClass("is-disabled");
		const edit = actions.createDiv({ cls: "clickable-icon outline-flashcards-edit", attr: { "aria-label": this.plugin.m.editLabel } });
		setIcon(edit, "pencil");
		if (this.canEdit()) edit.addEventListener("click", () => void this.startEdit());
		else edit.addClass("is-disabled");

		const card = this.phase === "done" ? undefined : s.queue[0];
		const label = card
			? deckLabel({ noteTags: this.plugin.noteTags(card.path), scope: s.scope, basename: noteCaption(card.path) })
			: deckTitle(s.scope, this.plugin.m);
		const status = header.createDiv({ cls: "outline-flashcards-status" });
		status.createSpan({ cls: "outline-flashcards-deck", text: label });
		const remaining = card ? s.queue.length : 0;
		const { current, total } = sessionProgress({ reviewed: s.reviewed, remaining });
		status.createSpan({ cls: "outline-flashcards-progress", text: `${current}/${total}` });

		// Empty right cell: Obsidian's own close X sits over it, untouched.
		header.createDiv({ cls: "outline-flashcards-close-space" });
	}
}
