import {
	App,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TAbstractFile,
	TFile,
	debounce,
	normalizePath,
	getAllTags,
} from "obsidian";
import { CardIndex } from "./card-index";
import { DEFAULT_SETTINGS, PluginData, isValidMarker, parseData } from "./data";
import { hasWantedTag, isExcluded, parseFolderList, parseTagList } from "./filter";
import { type AppendResult, type BlockId, type Card, appendBlockId, blockIdsIn, isBlockId } from "./parser";
import { migrateLegacy, moveLegacyKeys, stateOf, unusedKeys, withReview } from "./records";
import { writeSubtree } from "./edit-range";
import { ReviewModal } from "./review-modal";
import type { ReviewScope } from "./session";
import { REVIEW_LOG_FILE, logEntry, logLine } from "./review-log";
import { type Grade, buildQueue, dayKey, review } from "./schedule";

/** Thrown inside vault.process to leave the note untouched. */
class NoWrite extends Error {}

const ERROR_LOG_FILE = "error-log.jsonl";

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
	/** The open review, if any; it hears about note changes. */
	private activeReview: ReviewModal | null = null;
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
				if (!(file instanceof TFile)) return;
				void this.index.update(file).then(() => {
					refresh();
					this.activeReview?.onNoteChanged(file.path);
				});
			};
			this.registerEvent(this.app.vault.on("create", update));
			this.registerEvent(this.app.vault.on("modify", update));
			this.registerEvent(
				this.app.vault.on("delete", (file) => {
					this.index.remove(file.path);
					refresh();
					this.activeReview?.onNoteChanged(file.path);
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
		this.activeReview?.forceClose();
		const reviewScope: ReviewScope = file
			? { kind: "note", basename: file.basename }
			: { kind: "all", tags: this.data.settings.tags };
		this.activeReview = new ReviewModal(this.app, this, queue, reviewScope);
		this.activeReview.open();
	}

	reviewClosed(modal: ReviewModal) {
		if (this.activeReview === modal) this.activeReview = null;
		void this.refreshBadge();
	}

	onunload() {
		this.activeReview?.forceClose();
	}

	/**
	 * Saves a rating. A card's first rating first appends its block id to the
	 * note; if that fails the rating is not saved. Returns the card as it is
	 * now known (with its block id), or null when nothing was saved.
	 */
	async recordReview(card: Card, grade: Grade): Promise<Card | null> {
		let rated = card;
		if (card.blockId === null) {
			const r = await this.assignBlockId(card);
			if (r.kind === "failed") {
				new Notice(`Outline Flashcards: ${r.why}ので評価を保存しませんでした（${card.path}「${card.question}」）`);
				return null;
			}
			rated = r.card;
		}
		const now = Date.now();
		const prev = stateOf(rated, this.data.states);
		if (prev === undefined) {
			const today = dayKey(now);
			const count = this.data.newToday.day === today ? this.data.newToday.count : 0;
			this.data.newToday = { day: today, count: count + 1 };
		}
		this.data.states = withReview(this.data.states, rated, rated.blockId, review(prev, grade, now));
		await this.save();
		await this.appendLog(logLine(logEntry({ key: rated.key, at: now, grade, before: prev?.state ?? 0 })));
		return rated;
	}

	/** Appends to review-log.jsonl. A failure only warns: the rating is already in data.json. */
	private async appendLog(line: string) {
		const path = normalizePath(`${this.pluginDir()}/${REVIEW_LOG_FILE}`);
		const { adapter } = this.app.vault;
		try {
			if (await adapter.exists(path)) await adapter.append(path, line);
			else await adapter.write(path, line);
		} catch (error) {
			console.error(`Outline Flashcards: failed to append to ${path}`, error);
			new Notice("Outline Flashcards: 復習ログを書けませんでした（評価は保存済み）");
		}
	}

	/**
	 * Appends one failure to error-log.jsonl so it can be read later. Keeps the
	 * marker lines of the note (with line numbers) since those decide which line
	 * a card is. Never throws.
	 */
	private async logError(e: { where: string; why: string; card: Card; content: string | null; error: unknown }) {
		const markerLines =
			e.content === null
				? null
				: e.content
						.split("\n")
						.map((text, i) => ({ i, text: text.replace(/\r$/, "") }))
						.filter((l) => l.text.includes(this.data.settings.marker))
						.slice(0, 200);
		const entry = {
			t: new Date().toISOString(),
			v: this.manifest.version,
			where: e.where,
			why: e.why,
			path: e.card.path,
			question: e.card.question,
			indent: e.card.indent,
			line: e.card.line,
			marker: this.data.settings.marker,
			error: e.error === null ? null : String(e.error instanceof Error ? (e.error.stack ?? e.error.message) : e.error),
			markerLines,
		};
		const path = normalizePath(`${this.pluginDir()}/${ERROR_LOG_FILE}`);
		const { adapter } = this.app.vault;
		try {
			const line = JSON.stringify(entry) + "\n";
			if (await adapter.exists(path)) await adapter.append(path, line);
			else await adapter.write(path, line);
		} catch (error) {
			console.error(`Outline Flashcards: failed to append to ${path}`, error);
		}
	}

	private pluginDir() {
		return this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
	}

	/**
	 * Gives a card its block id (appended to its line) and moves any legacy
	 * record onto it. The only write this plugin makes to notes.
	 */
	async assignBlockId(card: Card): Promise<{ kind: "ok"; card: Card } | { kind: "failed"; why: string }> {
		const r = await this.writeBlockId(card);
		if (r.kind === "failed") return r;
		const written = r.blockId;
		const migrated = migrateLegacy(this.data.states, card, written);
		if (migrated) {
			this.data.states = migrated;
			await this.save();
		}
		return { kind: "ok", card: { ...card, key: written, blockId: written } };
	}

	/**
	 * Appends ` ^id` to the card's line with vault.process. Only that line end
	 * changes. Returns the id, or why it could not be written.
	 */
	private async writeBlockId(card: Card): Promise<{ kind: "ok"; blockId: BlockId } | { kind: "failed"; why: string }> {
		const seen: { content: string | null; error: unknown } = { content: null, error: null };
		const fail = (why: string) => {
			void this.logError({ where: "blockId", why, card, content: seen.content, error: seen.error });
			return { kind: "failed" as const, why };
		};
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) return fail("ノートが見つからない");
		const taken = new Set<string>(this.index.cards().flatMap((c) => (c.blockId === null ? [] : [c.blockId])));
		const outcome: { result: AppendResult | null } = { result: null };
		try {
			await this.app.vault.process(file, (content) => {
				seen.content = content;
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
				seen.error = error;
				return fail("ノートに書き込めなかった");
			}
		}
		const result = outcome.result;
		switch (result?.kind) {
			case "added":
			case "existing":
				return { kind: "ok", blockId: result.blockId };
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

	/**
	 * Writes an in-modal edit back over the card's line and its subtree with
	 * vault.process. Nothing is written if the card cannot be found or that
	 * part of the note changed since the editor opened.
	 */
	async writeSubtree(edit: { card: Card; shown: string; draft: string }): Promise<{ kind: "saved" } | { kind: "failed"; why: string }> {
		const file = this.app.vault.getAbstractFileByPath(edit.card.path);
		if (!(file instanceof TFile)) return { kind: "failed", why: "ノートが見つからない" };
		const outcome: { result: ReturnType<typeof writeSubtree> | null } = { result: null };
		try {
			await this.app.vault.process(file, (content) => {
				const result = writeSubtree({ content, card: edit.card, marker: this.data.settings.marker, shown: edit.shown, edited: edit.draft });
				outcome.result = result;
				if (result.kind === "saved") return result.content;
				throw new NoWrite();
			});
		} catch (error) {
			if (!(error instanceof NoWrite)) {
				console.error(`Outline Flashcards: failed to write edit to ${edit.card.path}`, error);
				return { kind: "failed", why: "ノートに書き込めなかった" };
			}
		}
		const result = outcome.result;
		switch (result?.kind) {
			case "saved":
				return { kind: "saved" };
			case "changed":
				return { kind: "failed", why: "編集を開いたあとにノートのこの部分が変わった" };
			case "notFound":
			case undefined:
				return { kind: "failed", why: "ノートの中にこのカードの行が見つからなかった" };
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
		if (file instanceof TFile) {
			await this.index.rename(file, oldPath);
			this.activeReview?.onNoteChanged(file.path, oldPath);
		} else this.index.remove(oldPath);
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
