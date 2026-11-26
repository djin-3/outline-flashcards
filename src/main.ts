import {
	App,
	MarkdownView,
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
import { DEFAULT_SETTINGS, PluginData, isValidMarker, parseData, parseLineList, syntaxOf } from "./data";
import { hasWantedTag, isExcluded, parseFolderList, parseTagList } from "./filter";
import { type AppendResult, type BlockId, type Card, appendBlockId, blockIdsIn, isBlockId } from "./parser";
import { migrateLegacy, moveLegacyKeys, stateOf, unusedKeys, withReview } from "./records";
import { DeckModal } from "./deck-modal";
import { type DeckRow, deckRows } from "./decks";
import { flash, flashField } from "./flash";
import { ReviewModal } from "./review-modal";
import { type ReviewCheckpoint, type ReviewScope, type ReviewSession, keysOf, refreshQueue } from "./session";
import { REVIEW_LOG_FILE, logEntry, logLine, withoutLastLine } from "./review-log";
import { type Grade, buildQueue, dayKey, review, sessionCards } from "./schedule";
import { scheduleIdle } from "./startup";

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
	/** A session set aside by the pencil while the card is edited in its note. Memory only. */
	private paused: ReviewSession | null = null;
	private pausedBar: HTMLElement | null = null;
	readonly requestBadgeRefresh = debounce(() => void this.refreshBadge(), 1000, true);

	async onload() {
		this.data = parseData(await this.loadData());
		this.index = new CardIndex(this.app.vault, () => syntaxOf(this.data.settings), (message) => new Notice(message));
		this.registerEditorExtension(flashField);

		const ribbon = this.addRibbonIcon("layers", "Outline Flashcards: 全ノートを復習", () => {
			void this.chooseDeck();
		});
		this.badge = ribbon.createSpan({ cls: "outline-flashcards-badge" });

		this.addCommand({
			id: "review-all",
			name: "全ノートを復習",
			callback: () => void this.chooseDeck(),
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
			id: "resume-review",
			name: "復習を再開",
			checkCallback: (checking) => {
				if (!this.paused) return false;
				if (!checking) void this.resumeReview();
				return true;
			},
		});
		this.addCommand({
			id: "stop-review",
			name: "復習をやめる",
			checkCallback: (checking) => {
				if (!this.paused) return false;
				if (!checking) this.stopPaused();
				return true;
			},
		});
		this.addCommand({
			id: "clean-unused-records",
			name: "使われていない記録を掃除",
			callback: () => void this.cleanUnusedRecords(),
		});
		this.addSettingTab(new SettingsTab(this.app, this));

		// Do not read the vault or take startup events here: on mobile those
		// events replay every file, and a full scan would compete with the first note.
		// The first full read after idle covers anything that happened in between.
		this.register(() => {
			this.startCancelled = true;
		});
		this.app.workspace.onLayoutReady(() => {
			scheduleIdle(() => this.startAfterLayout());
		});
	}

	private startCancelled = false;

	/** After layout-ready and an idle slot: listen, then read the vault for the badge. */
	private startAfterLayout() {
		if (this.startCancelled) return;
		const refresh = this.requestBadgeRefresh;
		// Tags come from the metadata cache, which updates after "modify".
		this.registerEvent(this.app.metadataCache.on("changed", refresh));
		this.registerEvent(this.app.metadataCache.on("resolved", refresh));
		this.registerInterval(window.setInterval(refresh, 10 * 60_000));
		const update = (file: TAbstractFile) => {
			if (!(file instanceof TFile)) return;
			void this.index.update(file).then(() => {
				refresh();
				this.activeReview?.onNoteChanged(file.path);
				this.refreshPaused(file.path);
			});
		};
		this.registerEvent(this.app.vault.on("create", update));
		this.registerEvent(this.app.vault.on("modify", update));
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				this.index.remove(file.path);
				refresh();
				this.activeReview?.onNoteChanged(file.path);
				this.refreshPaused(file.path);
			}),
		);
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => void this.onRename(file, oldPath)));
		void this.index.ready().then(() => this.refreshBadge());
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

	/** The given note's cards, freshly read (no filters). */
	private async noteCards(file: TFile): Promise<Card[]> {
		await this.index.ready();
		await this.index.update(file);
		return this.index.cards().filter((card) => card.path === file.path);
	}

	newRemaining(now: number): number {
		const used = this.data.newToday.day === dayKey(now) ? this.data.newToday.count : 0;
		return Math.max(0, this.data.settings.newPerDay - used);
	}

	/** 全ノートを復習: pick 全タグ or one tag first. */
	async chooseDeck() {
		await this.index.ready();
		const byPath = new Map<string, Card[]>();
		for (const card of this.filteredCards()) {
			const list = byPath.get(card.path);
			if (list) list.push(card);
			else byPath.set(card.path, [card]);
		}
		const notes = [...byPath].map(([path, cards]) => ({ tags: this.noteTags(path), cards }));
		const now = Date.now();
		const limit = this.newRemaining(now);
		const rows = deckRows(notes, this.data.settings.tags).map((row) => {
			const q = buildQueue(row.cards, this.data.states, now, limit);
			return { row, due: q.due.length + q.fresh.length };
		});
		new DeckModal(
			this.app,
			rows,
			this.data.expandedDecks,
			(row) => this.startDeck(row),
			(tags) => {
				this.data.expandedDecks = tags;
				void this.save();
			},
		).open();
	}

	private startDeck(row: DeckRow) {
		const tags = row.tag === null ? this.data.settings.tags : [row.tag];
		this.startSession(row.cards, { kind: "all", tags });
	}

	/** このノートのカードを復習: starts at once, no filters. */
	async startReview(file: TFile) {
		this.startSession(await this.noteCards(file), { kind: "note", basename: file.basename });
	}

	private startSession(pool: Card[], scope: ReviewScope) {
		const now = Date.now();
		const queue = buildQueue(pool, this.data.states, now, this.newRemaining(now));
		if (queue.due.length + queue.fresh.length === 0) {
			new Notice("今日復習するカードはありません");
			return;
		}
		this.stopPaused();
		this.activeReview?.close();
		const cards = sessionCards(queue, { randomOrder: this.data.settings.randomOrder });
		this.openReview({ queue: cards, seen: new Set(cards.flatMap(keysOf)), reviewed: 0, scope, undo: [] });
	}

	private openReview(session: ReviewSession) {
		this.activeReview = new ReviewModal(this.app, this, session);
		this.activeReview.open();
	}

	reviewClosed(modal: ReviewModal) {
		if (this.activeReview === modal) this.activeReview = null;
		void this.refreshBadge();
	}

	/** Tags of a note (frontmatter and inline, with #), from the metadata cache. */
	noteTags(path: string): string[] {
		const file = this.app.vault.getAbstractFileByPath(path);
		const cache = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
		return (cache && getAllTags(cache)) ?? [];
	}

	/**
	 * The pencil: keeps the session in memory, closes the modal, and opens the
	 * current card's line in the normal editor. A floating bar offers
	 * 復習に戻る / 復習をやめる until one is chosen.
	 */
	async pauseReview(modal: ReviewModal) {
		const card = modal.session.queue[0];
		if (!card) return;
		this.paused = modal.session;
		modal.close();
		this.showPausedBar();
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) {
			new Notice(`Outline Flashcards: ${card.path} が見つかりません`);
			return;
		}
		const leaf = this.app.workspace.getLeaf(false);
		await leaf.openFile(file, { active: true, eState: { line: card.line } });
		if (!(leaf.view instanceof MarkdownView)) return;
		const editor = leaf.view.editor;
		const line = Math.min(card.line, editor.lastLine());
		const end = { line, ch: editor.getLine(line).length };
		editor.setCursor(end);
		editor.scrollIntoView({ from: { line, ch: 0 }, to: end }, true);
		editor.focus();
		// Editor.cm is Obsidian's CodeMirror view (undocumented); flash() checks it.
		if (leaf.view.getMode() === "source") flash((editor as unknown as { cm?: unknown }).cm, line);
	}

	/**
	 * Re-reads every note the paused session still points at, so edits made
	 * meanwhile (also by other plugins) show; cards that left their note are
	 * dropped. Reopens on the same card with the count continuing.
	 */
	async resumeReview() {
		const session = this.paused;
		if (!session) return;
		for (const path of new Set(session.queue.map((c) => c.path))) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) await this.index.update(file);
			else this.index.remove(path);
			this.refreshPaused(path);
		}
		this.stopPaused();
		if (session.queue.length === 0) {
			new Notice("Outline Flashcards: 残りのカードはありません");
			return;
		}
		this.activeReview?.close();
		this.openReview(session);
	}

	/** Forgets the paused session. Ratings already given stay saved. */
	stopPaused() {
		this.paused = null;
		this.pausedBar?.remove();
		this.pausedBar = null;
	}

	/** Follows a changed or moved note in the paused session, dropping cards that left it. */
	private refreshPaused(path: string, oldPath?: string) {
		const s = this.paused;
		if (!s) return;
		const r = refreshQueue({
			queue: s.queue,
			path,
			oldPath,
			noteCards: this.index.cards().filter((c) => c.path === path),
			seen: s.seen,
			states: this.data.states,
			newRemaining: this.newRemaining(Date.now()),
		});
		s.queue = r.currentGone ? r.queue.slice(1) : r.queue;
		r.added.flatMap(keysOf).forEach((k) => s.seen.add(k));
	}

	private showPausedBar() {
		this.pausedBar?.remove();
		const bar = document.body.createDiv({ cls: "outline-flashcards-paused-bar" });
		bar.createEl("button", { text: "復習に戻る", cls: "mod-cta" }).addEventListener("click", () => void this.resumeReview());
		bar.createEl("button", { text: "復習をやめる" }).addEventListener("click", () => this.stopPaused());
		this.pausedBar = bar;
	}

	onunload() {
		this.activeReview?.close();
		this.stopPaused();
	}

	/**
	 * Saves a rating. A card's first rating first appends its block id to the
	 * note; if that fails the rating is not saved. Returns the card as it is
	 * now known (with its block id), or null when nothing was saved.
	 */
	async recordReview(card: Card, grade: Grade): Promise<{ card: Card; logLine: string } | null> {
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
		const line = logLine(logEntry({ key: rated.key, at: now, grade, before: prev?.state ?? 0 }));
		await this.appendLog(line);
		return { card: rated, logLine: line };
	}

	/** Restores data.json to a checkpoint and drops that rating's log line if it is still last. */
	async revertReview(cp: ReviewCheckpoint) {
		this.data.states = { ...cp.states };
		this.data.newToday = { ...cp.newToday };
		await this.save();
		await this.removeLogLine(cp.logLine);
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

	/** Removes `line` only when it is still the last line, so an older entry is never dropped. */
	private async removeLogLine(line: string) {
		if (line === "") return;
		const path = normalizePath(`${this.pluginDir()}/${REVIEW_LOG_FILE}`);
		const { adapter } = this.app.vault;
		try {
			if (!(await adapter.exists(path))) return;
			const text = await adapter.read(path);
			const next = withoutLastLine(text, line);
			if (next === null) return;
			await adapter.write(path, next);
		} catch (error) {
			console.error(`Outline Flashcards: failed to trim ${path}`, error);
			new Notice("Outline Flashcards: 復習ログの取り消しに失敗しました（記録は戻しています）");
		}
	}

	/**
	 * Appends one failure to error-log.jsonl so it can be read later. Keeps the
	 * marker lines of the note (with line numbers) since those decide which line
	 * a card is. Never throws.
	 */
	private async logError(e: { where: string; why: string; card: Card; content: string | null; error: unknown }) {
		const syntax = syntaxOf(this.data.settings);
		const markers = [syntax.marker, ...syntax.separators, ...syntax.stops];
		const markerLines =
			e.content === null
				? null
				: e.content
						.split("\n")
						.map((text, i) => ({ i, text: text.replace(/\r$/, "") }))
						.filter((l) => markers.some((m) => l.text.includes(m)))
						.slice(0, 200);
		const entry = {
			t: new Date().toISOString(),
			v: this.manifest.version,
			where: e.where,
			why: e.why,
			path: e.card.path,
			question: e.card.question,
			kind: e.card.kind,
			indent: e.card.indent,
			line: e.card.line,
			marker: syntax.marker,
			separators: syntax.separators,
			stops: syntax.stops,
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
				const result = appendBlockId({ content, card, syntax: syntaxOf(this.data.settings), newId });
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
			this.refreshPaused(file.path, oldPath);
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
		// The marker, separator and stop change what is a card, so it needs a full re-read; filters only re-filter.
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
			.setName("除外記号")
			.setDesc(`答えの子項目の先頭につけると、その行とその下は答えに入らない。その行自体がカードなら、親の答えから外れるだけでカードとしては残る。空にすると無効。既定 ${DEFAULT_SETTINGS.exclude}。`)
			.addText((text) =>
				text.setValue(settings.exclude).onChange((value) => {
					const v = value.trim();
					if (v === settings.exclude) return;
					void update(() => (settings.exclude = v));
					reloadMarker();
				}),
			);
		const lineSetting = (name: string, desc: string, get: () => string, set: (v: string) => void) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addText((text) =>
					text.setValue(get()).onChange((value) => {
						const v = value.trim();
						if (v === "" || v === get()) return;
						void update(() => set(v));
						reloadMarker();
					}),
				);
		const aliasSetting = (name: string, desc: string, get: () => string[], set: (v: string[]) => void) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addTextArea((text) =>
					text
						.setPlaceholder("%% flash card %%\n<!-- card -->")
						.setValue(get().join("\n"))
						.onChange((value) => {
							void update(() => set(parseLineList(value)));
							reloadMarker();
						}),
				);
		lineSetting(
			"複数行カードの区切り",
			`この文字だけの行より上が問題、下が答え。行末の ^ID は付いていてよい。既定 ${DEFAULT_SETTINGS.separator}。`,
			() => settings.separator,
			(v) => (settings.separator = v),
		);
		lineSetting(
			"複数行カードの終わり",
			`この文字だけの行で答えが終わり、次の問題がその下から始まる。既定 ${DEFAULT_SETTINGS.stop}。`,
			() => settings.stop,
			(v) => (settings.stop = v),
		);
		aliasSetting(
			"区切りの別名",
			"1行に1つ。この文字だけの行も区切りになる。%% flash card %% や <!-- card --> のようなコメントを書けば、ノートの見た目に出ない。中身ではなく、書いた文字と行全体が同じかで判断する。",
			() => settings.separatorAliases,
			(v) => (settings.separatorAliases = v),
		);
		aliasSetting(
			"終わりの別名",
			"1行に1つ。この文字だけの行も終わりになる。",
			() => settings.stopAliases,
			(v) => (settings.stopAliases = v),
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
			.setName("ランダムに出す")
			.setDesc("オンにすると、今日出すカードの順番だけを混ぜる。復習の間隔は変わらない。")
			.addToggle((toggle) =>
				toggle.setValue(settings.randomOrder).onChange((value) => void update(() => (settings.randomOrder = value))),
			);
		new Setting(containerEl)
			.setName("対象タグ")
			.setDesc("カンマ区切り。# はあってもなくてもよい。#flashcards は #flashcards/english にも一致。空なら全ノート。設定すると、全ノートを復習の選択画面にはこのタグとその下のタグだけが並び、「全タグ」もこのタグのノートだけになる。「このノートのカードを復習」には効かない。")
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
