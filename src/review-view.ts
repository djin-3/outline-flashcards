// The review screen as a tab (ItemView), so the note can be edited beside it.
import { ItemView, MarkdownRenderer, MarkdownView, Notice, Platform, TFile, WorkspaceLeaf, Component } from "obsidian";
import type OutlineFlashcards from "./main";
import type { Card, RecordKey } from "./parser";
import { stateOf } from "./records";
import { GRADES, type Grade, type Queue, previewLabel } from "./schedule";
import { type Phase, keyAction, keysOf, refreshQueue, relocate } from "./session";

export const VIEW_TYPE = "outline-flashcards-review";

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

export class ReviewView extends ItemView {
	/** queue[0] is the card on screen. */
	private queue: Card[] = [];
	private readonly seen = new Set<RecordKey>();
	private reviewed = 0;
	private phase: Phase = "done";
	private started = false;
	/** Guards against double clicks while a rating or id write is in flight. */
	private busy = false;
	private renderer: Component | null = null;
	private editLeaf: WorkspaceLeaf | null = null;
	/** The "back to review" button added to the edit note's header. */
	private backButton: { view: MarkdownView; el: HTMLElement } | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: OutlineFlashcards,
	) {
		super(leaf);
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getDisplayText() {
		return "フラッシュカード復習";
	}

	getIcon() {
		return "layers";
	}

	async onOpen() {
		this.contentEl.addClass("outline-flashcards-view");
		this.contentEl.setAttr("tabindex", "-1");
		// Keys only reach this listener while focus is inside the review view.
		this.registerDomEvent(this.contentEl, "keydown", (event) => {
			const action = keyAction(
				{ key: event.key, modified: event.ctrlKey || event.metaKey || event.altKey, inEditable: isEditable(event.target) },
				this.phase,
			);
			if (!action) return;
			event.preventDefault();
			if (action.kind === "reveal") this.setPhase("answer");
			else if (action.kind === "next") this.next();
			else void this.grade(action.grade);
		});
		this.render();
	}

	/** Closing the tab ends the session; ratings are already saved one by one. */
	async onClose() {
		this.queue = [];
		this.phase = "done";
		this.renderer?.unload();
		this.backButton?.el.remove();
		this.backButton = null;
		void this.plugin.refreshBadge();
	}

	/** Brings the review tab to the front (on mobile the edit note covers it). */
	async reveal() {
		await this.app.workspace.revealLeaf(this.leaf);
		this.app.workspace.setActiveLeaf(this.leaf, { focus: true });
		this.contentEl.focus();
	}

	/** Puts a "back to review" button in the edit note's header, once per view. */
	private addBackButton(view: MarkdownView) {
		if (this.backButton?.view === view && this.backButton.el.isConnected) return;
		this.backButton?.el.remove();
		const el = view.addAction("layers", "フラッシュカード復習に戻る", () => void this.reveal());
		this.backButton = { view, el };
	}

	start(queue: Queue) {
		this.queue = [...queue.due, ...queue.fresh];
		this.seen.clear();
		this.queue.flatMap(keysOf).forEach((k) => this.seen.add(k));
		this.reviewed = 0;
		this.started = true;
		this.setPhase(this.queue.length > 0 ? "question" : "done");
		this.contentEl.focus();
	}

	/** Called by the plugin after a note was re-read into the card index. */
	onNoteChanged(path: string, oldPath?: string) {
		if (!this.started || this.phase === "done") return;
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
		const touched = before?.path === (oldPath ?? path) || r.added.length > 0;
		if (touched) this.render();
	}

	private setPhase(phase: Phase) {
		this.phase = phase;
		this.render();
	}

	private next() {
		this.queue.shift();
		this.setPhase(this.queue.length > 0 ? "question" : "done");
		this.contentEl.focus();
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
				// "Again" cards come back later in the same session.
				if (grade === "again") this.queue.push(saved);
			}
		} finally {
			this.busy = false;
		}
		this.setPhase(this.queue.length > 0 ? "question" : "done");
		this.contentEl.focus();
	}

	/** Opens the card's note beside the review (a new tab on mobile), cursor on the card line. */
	private async edit() {
		const card = this.queue[0];
		if (this.busy || !card || (this.phase !== "question" && this.phase !== "answer")) return;
		this.busy = true;
		try {
			let target = card;
			if (card.blockId === null) {
				// Without an id an edited question could not be followed, so add one first.
				const r = await this.plugin.assignBlockId(card);
				if (r.kind === "ok") target = r.card;
				else new Notice(`Outline Flashcards: ${r.why}ので ID を付けずに開きます。問題文を直すと、今回の復習ではこのカードを追えなくなります`);
			}
			const file = this.app.vault.getAbstractFileByPath(target.path);
			if (!(file instanceof TFile)) {
				new Notice(`Outline Flashcards: ${target.path} が見つかりません`);
				return;
			}
			await this.plugin.index.update(file);
			target = relocate(target, this.plugin.index.cards().filter((c) => c.path === file.path)) ?? target;
			if (this.queue[0] === card) this.queue[0] = target;
			const leaf = this.editorLeaf();
			await leaf.openFile(file, { active: true, state: { mode: "source" }, eState: { line: target.line } });
			if (leaf.view instanceof MarkdownView) {
				this.addBackButton(leaf.view);
				const editor = leaf.view.editor;
				const line = Math.min(target.line, editor.lastLine());
				const end = { line, ch: editor.getLine(line).length };
				editor.setCursor(end);
				editor.scrollIntoView({ from: { line, ch: 0 }, to: end }, true);
				editor.focus();
			}
		} finally {
			this.busy = false;
		}
		this.render();
	}

	private editorLeaf(): WorkspaceLeaf {
		const kept = this.editLeaf;
		let attached = false;
		if (kept) this.app.workspace.iterateAllLeaves((l) => (attached ||= l === kept));
		if (kept && attached) return kept;
		this.editLeaf = Platform.isMobile ? this.app.workspace.getLeaf("tab") : this.app.workspace.createLeafBySplit(this.leaf, "vertical");
		return this.editLeaf;
	}

	private render() {
		const el = this.contentEl;
		el.empty();
		this.renderer?.unload();
		this.renderer = null;
		const box = el.createDiv({ cls: "outline-flashcards-card" });
		const card = this.queue[0];
		const actions = (parent: HTMLElement) => parent.createDiv({ cls: "outline-flashcards-actions" });
		if (!this.started) {
			box.createEl("p", { cls: "outline-flashcards-done", text: "コマンド「全ノートを復習」か「このノートのカードを復習」で始めてください。" });
			this.closeButton(actions(box));
			return;
		}
		if (this.phase === "done" || !card) {
			box.createEl("p", { cls: "outline-flashcards-done", text: `おつかれさま。${this.reviewed} 回復習しました。` });
			this.closeButton(actions(box));
			return;
		}
		const renderer = new Component();
		renderer.load();
		this.renderer = renderer;
		box.createDiv({ cls: "outline-flashcards-meta", text: `残り ${this.queue.length} 枚 · ${card.path}` });

		if (this.phase === "gone") {
			box.createEl("p", { cls: "outline-flashcards-gone", text: "このカードはノートからなくなりました。" });
			const row = actions(box);
			row.createEl("button", { text: "次へ", cls: "mod-cta" }).addEventListener("click", () => this.next());
			this.closeButton(row);
			return;
		}

		const question = box.createDiv({ cls: "outline-flashcards-question" });
		void MarkdownRenderer.render(this.app, card.question, question, card.path, renderer);
		const row = actions(box);
		if (this.phase === "question") {
			row.createEl("button", { text: "答えを見る", cls: "mod-cta" }).addEventListener("click", () => {
				this.setPhase("answer");
				this.contentEl.focus();
			});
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
		const editRow = actions(box);
		editRow.addClass("outline-flashcards-edit-row");
		editRow
			.createEl("button", { text: "編集", cls: "outline-flashcards-edit", attr: { "aria-label": "このカードのノートを横で開いて編集" } })
			.addEventListener("click", () => void this.edit());
		this.closeButton(editRow);
	}

	/** Ends the review by closing this tab; ratings are already saved. */
	private closeButton(parent: HTMLElement) {
		parent
			.createEl("button", { text: "復習を終える", cls: "outline-flashcards-close" })
			.addEventListener("click", () => this.leaf.detach());
	}
}
