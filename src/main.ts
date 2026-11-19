import {
	App,
	Component,
	MarkdownRenderer,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	debounce,
} from "obsidian";
import { DEFAULT_SETTINGS, PluginData, parseData } from "./data";
import { Card, CardId, parseCards, pathOfId } from "./parser";
import { GRADES, Grade, Queue, buildQueue, dayKey, previewLabel, review } from "./schedule";

const GRADE_LABELS: Record<Grade, string> = {
	again: "もう一回",
	hard: "難しい",
	good: "普通",
	easy: "簡単",
};

export default class OutlineFlashcards extends Plugin {
	data: PluginData = parseData(null);
	private badge: HTMLElement | null = null;

	async onload() {
		this.data = parseData(await this.loadData());

		const ribbon = this.addRibbonIcon("layers", "Outline Flashcards: 復習を始める", () => {
			void this.startReview(null);
		});
		this.badge = ribbon.createSpan({ cls: "outline-flashcards-badge" });

		this.addCommand({
			id: "review-all",
			name: "復習を始める",
			callback: () => void this.startReview(null),
		});
		this.addCommand({
			id: "review-current-note",
			name: "このノートのカードを復習",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (file?.extension !== "md") return false;
				if (!checking) void this.startReview(file);
				return true;
			},
		});
		this.addSettingTab(new SettingsTab(this.app, this));

		const refresh = debounce(() => void this.refreshBadge(), 2000, true);
		this.registerEvent(this.app.vault.on("modify", refresh));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => void this.moveStates(file.path, oldPath)));
		this.registerInterval(window.setInterval(refresh, 10 * 60_000));
		this.app.workspace.onLayoutReady(() => void this.refreshBadge());
	}

	/** Reads cards from the given note, or every markdown note. Read-only (cachedRead). */
	async collectCards(file: TFile | null): Promise<Card[]> {
		const files = file ? [file] : this.app.vault.getMarkdownFiles();
		const cards: Card[] = [];
		let failed = 0;
		for (const f of files) {
			try {
				const text = await this.app.vault.cachedRead(f);
				if (text.includes("::")) cards.push(...parseCards(f.path, text));
			} catch (error) {
				failed++;
				console.error(`Outline Flashcards: failed to read ${f.path}`, error);
			}
		}
		if (failed > 0) new Notice(`Outline Flashcards: ${failed} 件のノートを読めませんでした`);
		return cards;
	}

	newRemaining(now: number): number {
		const used = this.data.newToday.day === dayKey(now) ? this.data.newToday.count : 0;
		return Math.max(0, this.data.settings.newPerDay - used);
	}

	async startReview(file: TFile | null) {
		const now = Date.now();
		const queue = buildQueue(await this.collectCards(file), this.data.states, now, this.newRemaining(now));
		if (queue.due.length + queue.fresh.length === 0) {
			new Notice("今日復習するカードはありません");
			return;
		}
		new ReviewModal(this.app, this, queue).open();
	}

	async recordReview(card: Card, grade: Grade) {
		const now = Date.now();
		const prev = this.data.states[card.id];
		if (prev === undefined) {
			const today = dayKey(now);
			const count = this.data.newToday.day === today ? this.data.newToday.count : 0;
			this.data.newToday = { day: today, count: count + 1 };
		}
		this.data.states[card.id] = review(prev, grade, now);
		await this.save();
	}

	async save() {
		try {
			await this.saveData(this.data);
		} catch (error) {
			console.error("Outline Flashcards: failed to save data", error);
			new Notice("Outline Flashcards: 復習記録を保存できませんでした");
		}
	}

	/** Keeps review history when a note is renamed or moved. */
	private async moveStates(newPath: string, oldPath: string) {
		let moved = false;
		for (const [id, state] of Object.entries(this.data.states)) {
			const key = id as CardId;
			if (pathOfId(key) !== oldPath) continue;
			const newId = `${newPath}${key.slice(oldPath.length)}` as CardId;
			this.data.states[newId] = state;
			delete this.data.states[key];
			moved = true;
		}
		if (moved) await this.save();
	}

	async refreshBadge() {
		if (!this.badge) return;
		const now = Date.now();
		const { due, fresh } = buildQueue(await this.collectCards(null), this.data.states, now, this.newRemaining(now));
		const total = due.length + fresh.length;
		this.badge.setText(total > 0 ? String(total) : "");
		this.badge.parentElement?.setAttribute(
			"aria-label",
			`Outline Flashcards: 復習を始める（期限 ${due.length} / 新規 ${fresh.length}）`,
		);
	}
}

class ReviewModal extends Modal {
	private readonly cards: Card[];
	private readonly renderer = new Component();
	private reviewed = 0;
	private revealed = false;

	constructor(app: App, private readonly plugin: OutlineFlashcards, queue: Queue) {
		super(app);
		this.cards = [...queue.due, ...queue.fresh];
	}

	onOpen() {
		this.modalEl.addClass("outline-flashcards-modal");
		this.renderer.load();
		this.scope.register([], " ", () => {
			this.reveal();
			return false;
		});
		GRADES.forEach((grade, i) => {
			this.scope.register([], String(i + 1), () => {
				void this.grade(grade);
				return false;
			});
		});
		this.show();
	}

	onClose() {
		this.renderer.unload();
		this.contentEl.empty();
		void this.plugin.refreshBadge();
	}

	private get current(): Card | undefined {
		return this.cards[0];
	}

	private show() {
		const { contentEl } = this;
		contentEl.empty();
		this.revealed = false;
		const card = this.current;
		if (!card) {
			contentEl.createEl("p", { cls: "outline-flashcards-done", text: `おつかれさま。${this.reviewed} 回復習しました。` });
			return;
		}
		contentEl.createDiv({ cls: "outline-flashcards-meta", text: `残り ${this.cards.length} 枚 · ${card.path}` });
		const question = contentEl.createDiv({ cls: "outline-flashcards-question" });
		void MarkdownRenderer.render(this.app, card.question, question, card.path, this.renderer);
		contentEl.createDiv({ cls: "outline-flashcards-answer" });
		const actions = contentEl.createDiv({ cls: "outline-flashcards-actions" });
		const showBtn = actions.createEl("button", { text: "答えを見る", cls: "mod-cta" });
		showBtn.addEventListener("click", () => this.reveal());
	}

	private reveal() {
		const card = this.current;
		if (!card || this.revealed) return;
		this.revealed = true;
		const answer = this.contentEl.querySelector<HTMLElement>(".outline-flashcards-answer");
		const actions = this.contentEl.querySelector<HTMLElement>(".outline-flashcards-actions");
		if (!answer || !actions) return;
		void MarkdownRenderer.render(this.app, card.answer, answer, card.path, this.renderer);
		actions.empty();
		const now = Date.now();
		const prev = this.plugin.data.states[card.id];
		for (const grade of GRADES) {
			const btn = actions.createEl("button", { cls: `outline-flashcards-grade is-${grade}` });
			btn.createDiv({ text: GRADE_LABELS[grade] });
			btn.createDiv({ cls: "outline-flashcards-interval", text: previewLabel(prev, grade, now) });
			btn.addEventListener("click", () => void this.grade(grade));
		}
	}

	private async grade(grade: Grade) {
		if (!this.revealed) return;
		this.revealed = false;
		const card = this.cards.shift();
		if (!card) return;
		this.reviewed++;
		await this.plugin.recordReview(card, grade);
		// "Again" cards come back later in the same session.
		if (grade === "again") this.cards.push(card);
		this.show();
	}
}

class SettingsTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: OutlineFlashcards) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl)
			.setName("1日の新規カード上限")
			.setDesc(`1日に初めて出すカードの枚数。既定 ${DEFAULT_SETTINGS.newPerDay}。`)
			.addText((text) =>
				text.setValue(String(this.plugin.data.settings.newPerDay)).onChange(async (value) => {
					const n = Number(value);
					if (!Number.isInteger(n) || n < 0) return;
					this.plugin.data.settings.newPerDay = n;
					await this.plugin.save();
					void this.plugin.refreshBadge();
				}),
			);
	}
}
