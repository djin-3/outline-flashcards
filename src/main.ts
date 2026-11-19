import {
	App,
	Component,
	MarkdownRenderer,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TAbstractFile,
	TFile,
	debounce,
	getAllTags,
} from "obsidian";
import { CardIndex } from "./card-index";
import { DEFAULT_SETTINGS, PluginData, isValidMarker, parseData } from "./data";
import { hasWantedTag, isExcluded, parseFolderList, parseTagList } from "./filter";
import { type AppendResult, type BlockId, type Card, appendBlockId, blockIdsIn, isBlockId } from "./parser";
import { moveLegacyKeys, stateOf, unusedKeys, withReview } from "./records";
import { GRADES, Grade, Queue, buildQueue, dayKey, previewLabel, review } from "./schedule";

const GRADE_LABELS: Record<Grade, string> = {
	again: "もう一回",
	hard: "難しい",
	good: "普通",
	easy: "簡単",
};

/** Thrown inside vault.process to leave the note untouched. */
class NoWrite extends Error {}

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function randomBlockId(): BlockId {
	const bytes = crypto.getRandomValues(new Uint8Array(6));
	const id = Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join("");
	if (!isBlockId(id)) throw new Error("unreachable: generated id has invalid characters");
	return id;
}

export default class OutlineFlashcards extends Plugin {
	data: PluginData = parseData(null);
	index!: CardIndex;
	private badge: HTMLElement | null = null;
	readonly requestBadgeRefresh = debounce(() => void this.refreshBadge(), 1000, true);

	async onload() {
		this.data = parseData(await this.loadData());
		this.index = new CardIndex(this.app.vault, () => this.data.settings.marker);

		const ribbon = this.addRibbonIcon("layers", "Outline Flashcards: 全ノートを復習", () => {
			void this.startReview(null);
		});
		this.badge = ribbon.createSpan({ cls: "outline-flashcards-badge" });

		this.addCommand({
			id: "review-all",
			name: "全ノートを復習",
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
		this.addCommand({
			id: "clean-unused-records",
			name: "使われていない記録を掃除",
			callback: () => void this.cleanUnusedRecords(),
		});
		this.addSettingTab(new SettingsTab(this.app, this));

		const refresh = this.requestBadgeRefresh;
		// Tags come from the metadata cache, which updates after "modify".
		this.registerEvent(this.app.metadataCache.on("changed", refresh));
		this.registerEvent(this.app.metadataCache.on("resolved", refresh));
		this.registerInterval(window.setInterval(refresh, 10 * 60_000));
		// Vault events before layout-ready replay every file as "create"; the first full read covers them.
		this.app.workspace.onLayoutReady(() => {
			const update = (file: TAbstractFile) => {
				if (file instanceof TFile) void this.index.update(file).then(refresh);
			};
			this.registerEvent(this.app.vault.on("create", update));
			this.registerEvent(this.app.vault.on("modify", update));
			this.registerEvent(
				this.app.vault.on("delete", (file) => {
					this.index.remove(file.path);
					refresh();
				}),
			);
			this.registerEvent(this.app.vault.on("rename", (file, oldPath) => void this.onRename(file, oldPath)));
			void this.index.ready().then(() => this.refreshBadge());
		});
	}

	/** Cards in notes that pass the tag filter and excluded folders. */
	private filteredCards(): Card[] {
		const filter = this.data.settings;
		const wanted = new Map<string, boolean>();
		const passes = (path: string): boolean => {
			if (isExcluded(path, filter)) return false;
			if (filter.tags.length === 0) return true;
			const file = this.app.vault.getAbstractFileByPath(path);
			const cache = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
			return hasWantedTag((cache && getAllTags(cache)) ?? [], filter);
		};
		return this.index.cards().filter((card) => {
			let ok = wanted.get(card.path);
			if (ok === undefined) wanted.set(card.path, (ok = passes(card.path)));
			return ok;
		});
	}

	/** The given note (no filters), or every note that passes the filters. */
	async collectCards(file: TFile | null): Promise<Card[]> {
		await this.index.ready();
		if (!file) return this.filteredCards();
		await this.index.update(file);
		return this.index.cards().filter((card) => card.path === file.path);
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

	/**
	 * Saves a rating. A card's first rating first appends its block id to the
	 * note; if that fails the rating is not saved. Returns the card as it is
	 * now known (with its block id), or null when nothing was saved.
	 */
	async recordReview(card: Card, grade: Grade): Promise<Card | null> {
		const blockId = card.blockId ?? (await this.writeBlockId(card));
		if (blockId === null) return null;
		const now = Date.now();
		const prev = stateOf(card, this.data.states);
		if (prev === undefined) {
			const today = dayKey(now);
			const count = this.data.newToday.day === today ? this.data.newToday.count : 0;
			this.data.newToday = { day: today, count: count + 1 };
		}
		this.data.states = withReview(this.data.states, card, blockId, review(prev, grade, now));
		await this.save();
		return { ...card, key: blockId, blockId };
	}

	/** Appends ` ^id` to the card's line with vault.process. Only that line end changes. */
	private async writeBlockId(card: Card): Promise<BlockId | null> {
		const fail = (why: string) => {
			new Notice(`Outline Flashcards: ${why}ので評価を保存しませんでした（${card.path}「${card.question}」）`);
			return null;
		};
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) return fail("ノートが見つからない");
		const taken = new Set<string>(this.index.cards().flatMap((c) => (c.blockId === null ? [] : [c.blockId])));
		const outcome: { result: AppendResult | null } = { result: null };
		try {
			await this.app.vault.process(file, (content) => {
				const inNote = blockIdsIn(content);
				let newId = randomBlockId();
				while (taken.has(newId) || inNote.has(newId)) newId = randomBlockId();
				const result = appendBlockId({ content, question: card.question, indent: card.indent, marker: this.data.settings.marker, newId });
				outcome.result = result;
				if (result.kind === "added") return result.content;
				throw new NoWrite();
			});
		} catch (error) {
			if (!(error instanceof NoWrite)) {
				console.error(`Outline Flashcards: failed to write block id to ${card.path}`, error);
				return fail("ノートに書き込めなかった");
			}
		}
		const result = outcome.result;
		switch (result?.kind) {
			case "added":
			case "existing":
				return result.blockId;
			case "ambiguous":
				return fail("同じ問題文の行が複数あって特定できなかった");
			case "notFound":
			case undefined:
				return fail("カードの行が見つからなかった");
			default: {
				const _exhaustive: never = result;
				return _exhaustive;
			}
		}
	}

	async save() {
		try {
			await this.saveData(this.data);
		} catch (error) {
			console.error("Outline Flashcards: failed to save data", error);
			new Notice("Outline Flashcards: 復習記録を保存できませんでした");
		}
	}

	private async onRename(file: TAbstractFile, oldPath: string) {
		// Block-id records do not depend on the path; only 0.2 legacy keys move.
		const moved = moveLegacyKeys(this.data.states, oldPath, file.path);
		if (moved) {
			this.data.states = moved;
			await this.save();
		}
		if (file instanceof TFile) await this.index.rename(file, oldPath);
		else this.index.remove(oldPath);
		this.requestBadgeRefresh();
	}

	/** Re-reads the whole vault (no filters), then asks before deleting orphan records. */
	async cleanUnusedRecords() {
		await this.index.reload();
		const keys = unusedKeys(this.data.states, this.index.everyCard());
		if (keys.length === 0) {
			new Notice("使われていない記録はありません");
			return;
		}
		new ConfirmModal(this.app, `どのノートにも対応するカードがない記録が ${keys.length} 件あります。消しますか？（元に戻せません）`, async () => {
			const states = { ...this.data.states };
			for (const key of keys) delete states[key];
			this.data.states = states;
			await this.save();
			new Notice(`${keys.length} 件の記録を消しました`);
			this.requestBadgeRefresh();
		}).open();
	}

	async refreshBadge() {
		if (!this.badge) return;
		await this.index.ready();
		const now = Date.now();
		const { due, fresh } = buildQueue(this.filteredCards(), this.data.states, now, this.newRemaining(now));
		const total = due.length + fresh.length;
		this.badge.setText(total > 0 ? String(total) : "");
		this.badge.parentElement?.setAttribute(
			"aria-label",
			`Outline Flashcards: 全ノートを復習（期限 ${due.length} / 新規 ${fresh.length}）`,
		);
	}
}

class ConfirmModal extends Modal {
	constructor(app: App, private readonly message: string, private readonly onConfirm: () => Promise<void>) {
		super(app);
	}

	onOpen() {
		this.contentEl.createEl("p", { text: this.message });
		const actions = this.contentEl.createDiv({ cls: "outline-flashcards-actions" });
		actions.createEl("button", { text: "やめる" }).addEventListener("click", () => this.close());
		const ok = actions.createEl("button", { text: "消す", cls: "mod-warning" });
		ok.addEventListener("click", () => {
			this.close();
			void this.onConfirm();
		});
	}

	onClose() {
		this.contentEl.empty();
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
		const prev = stateOf(card, this.plugin.data.states);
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
		const saved = await this.plugin.recordReview(card, grade);
		// Not saved (line not found): drop it from this session; the notice says why.
		if (saved) {
			this.reviewed++;
			// "Again" cards come back later in the same session.
			if (grade === "again") this.cards.push(saved);
		}
		this.show();
	}
}

class SettingsTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: OutlineFlashcards) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		const settings = this.plugin.data.settings;
		const update = async (change: () => void) => {
			change();
			await this.plugin.save();
			this.plugin.requestBadgeRefresh();
		};
		// The marker changes what is a card, so it needs a full re-read; filters only re-filter.
		const reloadMarker = debounce(() => void this.plugin.index.reload().then(() => this.plugin.refreshBadge()), 1000, true);
		containerEl.empty();
		new Setting(containerEl)
			.setName("カード記号")
			.setDesc(`問題と答えを区切る記号。空白は使えない。既定 ${DEFAULT_SETTINGS.marker}。`)
			.addText((text) =>
				text.setValue(settings.marker).onChange((value) => {
					const marker = value.trim();
					if (isValidMarker(marker) && marker !== settings.marker) {
						void update(() => (settings.marker = marker));
						reloadMarker();
					}
				}),
			);
		new Setting(containerEl)
			.setName("1日の新規カード上限")
			.setDesc(`1日に初めて出すカードの枚数。既定 ${DEFAULT_SETTINGS.newPerDay}。`)
			.addText((text) =>
				text.setValue(String(settings.newPerDay)).onChange((value) => {
					const n = Number(value);
					if (Number.isInteger(n) && n >= 0) void update(() => (settings.newPerDay = n));
				}),
			);
		new Setting(containerEl)
			.setName("対象タグ")
			.setDesc("カンマ区切り。# はあってもなくてもよい。#flashcards は #flashcards/english にも一致。空なら全ノート。「このノートのカードを復習」には効かない。")
			.addText((text) =>
				text
					.setPlaceholder("flashcards, 英単語")
					.setValue(settings.tags.join(", "))
					.onChange((value) => void update(() => (settings.tags = parseTagList(value)))),
			);
		new Setting(containerEl)
			.setName("除外フォルダ")
			.setDesc("1行に1つ。そのフォルダ配下はすべて除外。「このノートのカードを復習」には効かない。")
			.addTextArea((text) =>
				text
					.setPlaceholder("Templates\nArchive/old")
					.setValue(settings.excludedFolders.join("\n"))
					.onChange((value) => void update(() => (settings.excludedFolders = parseFolderList(value)))),
			);
	}
}
