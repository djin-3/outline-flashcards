import {
	App,
	MarkdownView,
	Modal,
	Notice,
	Plugin,
	Platform,
	PluginSettingTab,
	Setting,
	TAbstractFile,
	TFile,
	debounce,
	getAllTags,
	getLanguage,
	moment,
	normalizePath,
} from "obsidian";
import { CardIndex, type IndexProgress } from "./card-index";
import { DEFAULT_SETTINGS, PluginData, isValidMarker, parseData, syntaxOf } from "./data";
import { parseFolderList, parseTagList, passesFilter } from "./filter";
import { type AppendResult, type BlockId, type Card, appendBlockId, blockIdsIn, isBlockId } from "./parser";
import { migrateLegacy, moveLegacyKeys, stateOf, unusedKeys, withReview } from "./records";
import { DeckModal, type DeckChoice } from "./deck-modal";
import { type DeckRow, deckRows } from "./decks";
import { LOADING_NOTICE_MS, afterIfSlow, errorTextOf, revealDeckWhenReady, throttle } from "./loading";
import { flash, flashField } from "./flash";
import { type Messages, type WhyKey, languageOf, messagesFor } from "./i18n";
import { FIRST_MIN_ENTRIES, autoDue, describeJudgement } from "./auto-optimize";
import { type AutoRecord, FSRS_MODEL, applyParams, describeAuto, describeParams, swapParams, withAuto } from "./fsrs-params";
import { ERROR_LOG_FILE, mergeTrim, trimDue, trimErrorLog, trimReviewLog } from "./log-trim";
import { readEmbeddedWasm } from "./embedded-wasm";
import { OptimizerError, autoOptimize } from "./optimizer";
import { ReviewModal } from "./review-modal";
import { type ReviewCheckpoint, type ReviewScope, type ReviewSession, keysOf, refreshQueue } from "./session";
import { REVIEW_LOG_FILE, countEntries, logEntry, logLine, parseReviewLog, withoutLastLine } from "./review-log";
import { SerialLock, recoverFile, replaceFile } from "./safe-write";
import { GRADES, type Grade, buildQueue, dayKey, review, sessionCards } from "./schedule";
import { scheduleIdle } from "./startup";

/** Thrown inside vault.process to leave the note untouched. */
class NoWrite extends Error {}

/** The automatic upkeep (trim, optimize) waits this long after start, so it never competes with the first note. */
const STARTUP_DELAY_MS = 90_000;
/** ...and this long after a review window closes. */
const AFTER_SESSION_MS = 15_000;

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function randomBlockId(): BlockId {
	const bytes = crypto.getRandomValues(new Uint8Array(6));
	const id = Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join("");
	if (!isBlockId(id)) throw new Error("unreachable: generated id has invalid characters");
	return id;
}

/** Obsidian's interface language. getLanguage() exists from Obsidian 1.8; before that, moment's locale follows it. */
function obsidianLanguage(): string {
	return typeof getLanguage === "function" ? getLanguage() : moment.locale();
}

export default class OutlineFlashcards extends Plugin {
	data: PluginData = parseData(null);
	index!: CardIndex;
	/** Texts in Obsidian's language (Japanese or English), picked once at load. */
	m!: Messages;
	private badge: HTMLElement | null = null;
	/** The open review, if any; it hears about note changes. */
	private activeReview: ReviewModal | null = null;
	/** A session set aside by the pencil while the card is edited in its note. Memory only. */
	private paused: ReviewSession | null = null;
	private pausedBar: HTMLElement | null = null;
	readonly requestBadgeRefresh = debounce(() => void this.refreshBadge(), 1000, true);

	async onload() {
		this.data = parseData(await this.loadData());
		this.m = messagesFor(languageOf(obsidianLanguage()));
		this.index = new CardIndex(this.app.vault, () => syntaxOf(this.data.settings), (warning) => new Notice(this.m.indexWarning(warning)));
		this.registerEditorExtension(flashField);

		const ribbon = this.addRibbonIcon("layers", this.m.ribbon, () => {
			void this.chooseDeck();
		});
		this.badge = ribbon.createSpan({ cls: "outline-flashcards-badge" });
		this.paintBadgeLoading();

		this.addCommand({
			id: "review-all",
			name: this.m.cmdReviewAll,
			callback: () => void this.chooseDeck(),
		});
		this.addCommand({
			id: "review-current-note",
			name: this.m.cmdReviewNote,
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (file?.extension !== "md") return false;
				if (!checking) void this.startReview(file);
				return true;
			},
		});
		this.addCommand({
			id: "resume-review",
			name: this.m.cmdResume,
			checkCallback: (checking) => {
				if (!this.paused) return false;
				if (!checking) void this.resumeReview();
				return true;
			},
		});
		this.addCommand({
			id: "stop-review",
			name: this.m.cmdStop,
			checkCallback: (checking) => {
				if (!this.paused) return false;
				if (!checking) this.stopPaused();
				return true;
			},
		});
		this.addCommand({
			id: "clean-unused-records",
			name: this.m.cmdClean,
			callback: () => void this.cleanUnusedRecords(),
		});
		this.addSettingTab(new SettingsTab(this.app, this));

		// Do not read the vault or take startup events here: on mobile those
		// events replay every file, and a full scan would compete with the first note.
		// The first full read after idle covers anything that happened in between.
		this.register(() => {
			this.startCancelled = true;
			if (this.maintenanceTimer !== null) window.clearTimeout(this.maintenanceTimer);
		});
		// A trim that was cut off must be undone before anything appends to the logs.
		void this.inLogLock(async () => {
			for (const file of [REVIEW_LOG_FILE, ERROR_LOG_FILE]) {
				try {
					await recoverFile(this.app.vault.adapter, normalizePath(`${this.pluginDir()}/${file}`));
				} catch (error) {
					console.error(`Outline Flashcards: could not check ${file}`, error);
				}
			}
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
		this.requestMaintenance(STARTUP_DELAY_MS);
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

	/** Cards in notes that pass the tag filter and are not excluded by folder or tag. */
	private filteredCards(): Card[] {
		const filter = this.data.settings;
		const wanted = new Map<string, boolean>();
		const needTags = filter.tags.length > 0 || filter.excludedTags.length > 0;
		const passes = (path: string): boolean => {
			const noteTags = needTags ? this.noteTags(path) : [];
			return passesFilter(path, noteTags, filter);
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

	/** "Review all notes": pick All or one tag first. Opens at once; fills after the index is ready. */
	async chooseDeck() {
		void this.refreshBadge();
		const open = (rows: readonly DeckChoice[] | "loading") => {
			const modal = new DeckModal(
				this.app,
				this.m,
				rows,
				this.data.expandedDecks,
				(row) => this.startDeck(row),
				(tags) => {
					this.data.expandedDecks = tags;
					void this.save();
				},
			);
			modal.open();
			return modal;
		};
		if (this.index.isSettled()) {
			open(this.deckChoices());
			return;
		}
		const modal = open("loading");
		const progress = throttle((p: IndexProgress) => {
			if (!modal.wasDismissed()) modal.setProgress(p);
		}, 80);
		const unsubscribe = this.index.onProgress(progress.update);
		try {
			await revealDeckWhenReady({
				load: () => this.index.ready(),
				stillOpen: () => !modal.wasDismissed(),
				showRows: () => modal.setRows(this.deckChoices()),
				showError: (message) => modal.showError(message),
				errorText: (error) => this.m.deckLoadError(errorTextOf(error)),
			});
		} finally {
			progress.flush();
			unsubscribe();
		}
		void this.refreshBadge();
	}

	private deckChoices(): DeckChoice[] {
		const byPath = new Map<string, Card[]>();
		for (const card of this.filteredCards()) {
			const list = byPath.get(card.path);
			if (list) list.push(card);
			else byPath.set(card.path, [card]);
		}
		const notes = [...byPath].map(([path, cards]) => ({ tags: this.noteTags(path), cards }));
		const now = Date.now();
		const limit = this.newRemaining(now);
		return deckRows(notes, this.data.settings.tags, this.m.deckAllName).map((row) => {
			const q = buildQueue(row.cards, this.data.states, now, limit);
			return { row, due: q.due.length + q.fresh.length };
		});
	}

	private startDeck(row: DeckRow) {
		const tags = row.tag === null ? this.data.settings.tags : [row.tag];
		this.startSession(row.cards, { kind: "all", tags });
	}

	/** "Review cards in this note": starts at once, no filters. */
	async startReview(file: TFile) {
		const cards = await afterIfSlow(this.noteCards(file), LOADING_NOTICE_MS, () => {
			const notice = new Notice(this.m.loadingNotice, 0);
			return () => notice.hide();
		});
		this.startSession(cards, { kind: "note", basename: file.basename });
	}

	private startSession(pool: Card[], scope: ReviewScope) {
		const now = Date.now();
		const queue = buildQueue(pool, this.data.states, now, this.newRemaining(now));
		if (queue.due.length + queue.fresh.length === 0) {
			new Notice(this.m.noCardsToday);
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
		this.requestMaintenance(AFTER_SESSION_MS);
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
	 * "Back to review" / "Stop review" until one is chosen.
	 */
	async pauseReview(modal: ReviewModal) {
		const card = modal.session.queue[0];
		if (!card) return;
		this.paused = modal.session;
		modal.close();
		this.showPausedBar();
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) {
			new Notice(this.m.noteNotFound(card.path));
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
			new Notice(this.m.noCardsLeft);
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
		bar.createEl("button", { text: this.m.backToReview, cls: "mod-cta" }).addEventListener("click", () => void this.resumeReview());
		bar.createEl("button", { text: this.m.stopReview }).addEventListener("click", () => this.stopPaused());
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
				new Notice(this.m.ratingNotSaved(this.m.why[r.why], card.path, card.question));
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
		this.data.states = withReview(this.data.states, rated, rated.blockId, review(prev, grade, now, this.data.fsrs.current?.weights));
		await this.save();
		const line = logLine(logEntry({ key: rated.key, at: now, grade, before: prev?.state ?? 0 }));
		// Not awaited: the next card need not wait for the log. The lock keeps an undo's removal after this append.
		void this.appendLog(line);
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
			await this.inLogLock(async () => {
				if (await adapter.exists(path)) await adapter.append(path, line);
				else await adapter.write(path, line);
			});
		} catch (error) {
			console.error(`Outline Flashcards: failed to append to ${path}`, error);
			new Notice(this.m.logWriteFailed);
		}
	}

	/** Removes `line` only when it is still the last line, so an older entry is never dropped. */
	private async removeLogLine(line: string) {
		if (line === "") return;
		const path = normalizePath(`${this.pluginDir()}/${REVIEW_LOG_FILE}`);
		const { adapter } = this.app.vault;
		try {
			await this.inLogLock(async () => {
				if (!(await adapter.exists(path))) return;
				const text = await adapter.read(path);
				const next = withoutLastLine(text, line);
				if (next === null) return;
				await adapter.write(path, next);
			});
		} catch (error) {
			console.error(`Outline Flashcards: failed to trim ${path}`, error);
			new Notice(this.m.logUndoFailed);
		}
	}

	/**
	 * Appends one failure to error-log.jsonl so it can be read later. Keeps the
	 * marker lines of the note (with line numbers) since those decide which line
	 * a card is. Never throws.
	 */
	private async logError(e: { where: string; why: string; card: Card; content: string | null; error: unknown }) {
		const syntax = syntaxOf(this.data.settings);
		const markers = [syntax.marker, syntax.separator, syntax.stop];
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
			separator: syntax.separator,
			stop: syntax.stop,
			error: e.error === null ? null : String(e.error instanceof Error ? (e.error.stack ?? e.error.message) : e.error),
			markerLines,
		};
		await this.appendErrorLine(entry);
	}

	/** Appends one JSON line to error-log.jsonl. Never throws. */
	private async appendErrorLine(entry: object) {
		const path = normalizePath(`${this.pluginDir()}/${ERROR_LOG_FILE}`);
		const { adapter } = this.app.vault;
		try {
			const line = JSON.stringify(entry) + "\n";
			await this.inLogLock(async () => {
				if (await adapter.exists(path)) await adapter.append(path, line);
				else await adapter.write(path, line);
			});
		} catch (error) {
			console.error(`Outline Flashcards: failed to append to ${path}`, error);
		}
	}

	/** Serializes every read-modify-write of the two log files, so a trim never overlaps an append. */
	private readonly logLock = new SerialLock();

	private inLogLock<T>(work: () => Promise<T>): Promise<T> {
		return this.logLock.run(work);
	}

	private reviewInProgress(): boolean {
		return this.activeReview !== null || this.paused !== null;
	}

	private maintenanceTimer: number | null = null;
	private maintaining = false;

	/** Runs the upkeep once, `delayMs` from now. A later request replaces an earlier one. */
	private requestMaintenance(delayMs: number) {
		if (this.startCancelled) return;
		if (this.maintenanceTimer !== null) window.clearTimeout(this.maintenanceTimer);
		this.maintenanceTimer = window.setTimeout(() => {
			this.maintenanceTimer = null;
			void this.runMaintenance();
		}, delayMs);
	}

	/**
	 * The upkeep: trim the logs, then re-fit the FSRS weights, each only when its
	 * own condition says so. Not during a review (the closing window asks again),
	 * and never two at once. Nothing here shows a window or a failure notice.
	 */
	private async runMaintenance() {
		if (this.maintaining || this.startCancelled || this.reviewInProgress()) return;
		this.maintaining = true;
		try {
			await this.trimLogsIfDue();
			if (this.startCancelled || this.reviewInProgress()) return;
			await this.autoOptimizeIfDue();
		} finally {
			this.maintaining = false;
		}
	}

	/** Keeps review-log.jsonl and error-log.jsonl from growing without end (see log-trim.ts). Never throws. */
	private async trimLogsIfDue() {
		const now = Date.now();
		if (!trimDue(now, this.data.logsTrimmedAt)) return;
		// Saved first: a failure waits a week like a success, it does not repeat on every launch.
		this.data.logsTrimmedAt = now;
		await this.save();
		const { adapter } = this.app.vault;
		const jobs: { file: string; next: (text: string) => string | null }[] = [
			{
				file: REVIEW_LOG_FILE,
				next: (text) => {
					const trimmed = trimReviewLog(parseReviewLog(text).entries, now);
					return trimmed.droppedEntries > 0 ? trimmed.keep.map(logLine).join("") : null;
				},
			},
			{ file: ERROR_LOG_FILE, next: trimErrorLog },
		];
		for (const job of jobs) {
			// A review started: stop here; the closing window asks for upkeep again.
			if (this.reviewInProgress() || this.startCancelled) return;
			const path = normalizePath(`${this.pluginDir()}/${job.file}`);
			try {
				// Read under the lock, trim outside it (a big log takes a while), write under it again.
				let read: string | undefined;
				await this.inLogLock(async () => {
					if (await adapter.exists(path)) read = await adapter.read(path);
				});
				if (read === undefined) continue;
				const trimmed = job.next(read);
				if (trimmed === null) continue;
				if (this.reviewInProgress() || this.startCancelled) return;
				const before = read;
				await this.inLogLock(async () => {
					if (!(await adapter.exists(path))) return;
					const now = await adapter.read(path);
					const next = mergeTrim(before, now, trimmed, job.next);
					if (next !== null && next !== now) await replaceFile(adapter, path, next);
				});
			} catch (error) {
				console.error(`Outline Flashcards: could not trim ${job.file}`, error);
				await this.appendErrorLine(this.optimizerErrorEntry("trim", error, { where: "trim-log", file: job.file }));
			}
		}
	}

	/**
	 * Re-fits the FSRS weights when `autoDue` says so, and keeps them only when
	 * they predict better on recent reviews they were not trained on. A failure
	 * goes to the console and error-log.jsonl, and waits for the next condition.
	 */
	private async autoOptimizeIfDue() {
		const { adapter } = this.app.vault;
		const startedWith = this.data.fsrs.current;
		let entries = 0;
		try {
			const logPath = normalizePath(`${this.pluginDir()}/${REVIEW_LOG_FILE}`);
			let logText = "";
			try {
				if (await adapter.exists(logPath)) logText = await adapter.read(logPath);
			} catch (error) {
				throw new OptimizerError("log", error);
			}
			entries = countEntries(logText);
			if (!autoDue({ enabled: this.data.settings.autoOptimize, now: Date.now(), entries, last: this.data.fsrs.auto })) return;
			if (this.reviewInProgress() || this.startCancelled) return;
			const result = await autoOptimize({
				logText,
				readWasm: readEmbeddedWasm,
				messages: this.m,
				timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
				offsetMinutes: -new Date().getTimezoneOffset(),
				current: startedWith?.weights ?? null,
				// Let the screen paint between the heavy steps, so a phone does not look frozen.
				yieldToUi: () => new Promise<void>((resolve) => window.setTimeout(resolve, 30)),
			});
			// A review started, or the user stepped the weights back by hand while this ran: leave it for later.
			if (this.reviewInProgress() || this.startCancelled || this.data.fsrs.current !== startedWith) return;
			const now = Date.now();
			if (result.kind === "judged" && result.judgement.adopt && result.weights !== null) {
				const j = result.judgement;
				const record: AutoRecord = { at: now, entries, outcome: "adopted", detail: describeJudgement(j, this.m) };
				this.data.fsrs = withAuto(applyParams(this.data.fsrs, { model: FSRS_MODEL, weights: result.weights, at: now, items: result.items }), record);
				await this.save();
				new Notice(this.m.optimizedNotice(j.baseline, j.candidate));
				return;
			}
			const detail =
				result.kind === "judged"
					? result.judgement.adopt
						? this.m.keptAfterRetrain
						: describeJudgement(result.judgement, this.m)
					: this.m.tooFewDetail(result.kind === "too-few" ? result.items : 0);
			const outcome = result.kind === "judged" ? "kept" : "too-few";
			this.data.fsrs = withAuto(this.data.fsrs, { at: now, entries, outcome, detail });
			await this.save();
		} catch (error) {
			const stage = error instanceof OptimizerError ? error.stage : "other";
			console.error(`Outline Flashcards: automatic FSRS optimization failed at "${stage}"`, error);
			await this.appendErrorLine(this.optimizerErrorEntry(stage, error));
			const reason = error instanceof OptimizerError ? error.reason : error instanceof Error ? error.message : String(error);
			// `entries` is 0 when the log itself could not be read; the floor keeps that from counting as a doubling at once.
			this.data.fsrs = withAuto(this.data.fsrs, { at: Date.now(), entries: Math.max(entries, FIRST_MIN_ENTRIES), outcome: "failed", detail: this.m.failedDetail(stage, reason.slice(0, 120)) });
			await this.save();
		}
	}

	/** What a remote reader needs to trace the failure: stage, stacks (with cause), and the host. */
	private optimizerErrorEntry(stage: string, error: unknown, extra: { where: string; file?: string } = { where: "optimizer" }) {
		const stackOf = (e: unknown): string => (e instanceof Error ? (e.stack ?? e.message) : String(e));
		return {
			t: new Date().toISOString(),
			v: this.manifest.version,
			...extra,
			stage,
			error: stackOf(error),
			cause: error instanceof OptimizerError ? stackOf(error.cause) : null,
			host: {
				mobile: Platform.isMobile,
				ios: Platform.isIosApp,
				android: Platform.isAndroidApp,
				userAgent: navigator.userAgent,
				webAssembly: typeof WebAssembly,
			},
		};
	}

	/**
	 * After the user steps the weights back by hand, the automatic check waits for
	 * the log to double or a month to pass, so it does not undo the choice at once.
	 */
	private async holdAuto(detail: string): Promise<AutoRecord> {
		let entries = this.data.fsrs.auto?.entries ?? 0;
		try {
			const path = normalizePath(`${this.pluginDir()}/${REVIEW_LOG_FILE}`);
			if (await this.app.vault.adapter.exists(path)) entries = countEntries(await this.app.vault.adapter.read(path));
		} catch (error) {
			console.error("Outline Flashcards: could not count the review log", error);
		}
		return { at: Date.now(), entries, outcome: "held", detail };
	}

	/** Back to the default weights. The weights in use stay in the undo slot. */
	async resetFsrs() {
		const held = await this.holdAuto(this.m.heldAfterReset);
		this.data.fsrs = withAuto(applyParams(this.data.fsrs, null), held);
		await this.save();
		new Notice(this.m.resetNotice);
	}

	/** Swaps the weights in use with the previous ones (twice = back where it was). */
	async swapFsrs() {
		const held = await this.holdAuto(this.m.heldAfterSwap);
		this.data.fsrs = withAuto(swapParams(this.data.fsrs), held);
		await this.save();
		new Notice(this.m.swapNotice);
	}

	private pluginDir() {
		return this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
	}

	/**
	 * Gives a card its block id (appended to its line) and moves any legacy
	 * record onto it. The only write this plugin makes to notes.
	 */
	async assignBlockId(card: Card): Promise<{ kind: "ok"; card: Card } | { kind: "failed"; why: WhyKey }> {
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
	private async writeBlockId(card: Card): Promise<{ kind: "ok"; blockId: BlockId } | { kind: "failed"; why: WhyKey }> {
		const seen: { content: string | null; error: unknown } = { content: null, error: null };
		const fail = (why: WhyKey) => {
			void this.logError({ where: "blockId", why, card, content: seen.content, error: seen.error });
			return { kind: "failed" as const, why };
		};
		const file = this.app.vault.getAbstractFileByPath(card.path);
		if (!(file instanceof TFile)) return fail("note-missing");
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
				return fail("write-failed");
			}
		}
		const result = outcome.result;
		switch (result?.kind) {
			case "added":
			case "existing":
				return { kind: "ok", blockId: result.blockId };
			case "ambiguous":
				return fail("ambiguous");
			case "notFound":
			case undefined:
				return fail("line-missing");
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
			new Notice(this.m.saveFailed);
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
		await afterIfSlow(this.index.reload(), LOADING_NOTICE_MS, () => {
			const notice = new Notice(this.m.loadingNotice, 0);
			return () => notice.hide();
		});
		const keys = unusedKeys(this.data.states, this.index.everyCard());
		if (keys.length === 0) {
			new Notice(this.m.noUnusedRecords);
			return;
		}
		new ConfirmModal(this.app, this.m, this.m.confirmClean(keys.length), async () => {
			const states = { ...this.data.states };
			for (const key of keys) delete states[key];
			this.data.states = states;
			await this.save();
			new Notice(this.m.cleaned(keys.length));
			this.requestBadgeRefresh();
		}).open();
	}

	private paintBadgeLoading() {
		if (!this.badge) return;
		this.badge.setText("…");
		this.badge.parentElement?.setAttribute("aria-label", this.m.badgeLoading);
	}

	async refreshBadge() {
		if (!this.badge) return;
		if (!this.index.isSettled()) {
			this.paintBadgeLoading();
			// Do not call ready() here: the first read still waits for layout-ready and idle.
			if (this.index.isLoading()) void this.index.ready().then(() => this.refreshBadge(), () => this.refreshBadge());
			return;
		}
		const now = Date.now();
		const { due, fresh } = buildQueue(this.filteredCards(), this.data.states, now, this.newRemaining(now));
		const total = due.length + fresh.length;
		this.badge.setText(total > 0 ? String(total) : "");
		this.badge.parentElement?.setAttribute(
			"aria-label",
			this.m.badgeLabel(due.length, fresh.length),
		);
	}
}

class ConfirmModal extends Modal {
	constructor(app: App, private readonly m: Messages, private readonly message: string, private readonly onConfirm: () => Promise<void>) {
		super(app);
	}

	onOpen() {
		this.contentEl.createEl("p", { text: this.message });
		const actions = this.contentEl.createDiv({ cls: "outline-flashcards-actions" });
		actions.createEl("button", { text: this.m.cancel }).addEventListener("click", () => this.close());
		const ok = actions.createEl("button", { text: this.m.delete, cls: "mod-warning" });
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
		const m = this.plugin.m;
		const update = async (change: () => void) => {
			change();
			await this.plugin.save();
			this.plugin.requestBadgeRefresh();
		};
		// The marker, separator and stop change what is a card, so it needs a full re-read; filters only re-filter.
		const reloadMarker = debounce(() => {
			void this.plugin.index.reload();
			void this.plugin.refreshBadge();
		}, 1000, true);
		containerEl.empty();
		new Setting(containerEl)
			.setName(m.markerName)
			.setDesc(m.markerDesc(DEFAULT_SETTINGS.marker))
			.addText((text) =>
				text.setValue(settings.marker).onChange((value) => {
					const marker = value.trim();
					if (isValidMarker(marker) && marker !== settings.marker) {
						void update(() => (settings.marker = marker));
						reloadMarker();
					}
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
		new Setting(containerEl)
			.setName(m.newPerDayName)
			.setDesc(m.newPerDayDesc(DEFAULT_SETTINGS.newPerDay))
			.addText((text) =>
				text.setValue(String(settings.newPerDay)).onChange((value) => {
					const n = Number(value);
					if (Number.isInteger(n) && n >= 0) void update(() => (settings.newPerDay = n));
				}),
			);
		new Setting(containerEl)
			.setName(m.randomName)
			.setDesc(m.randomDesc)
			.addToggle((toggle) =>
				toggle.setValue(settings.randomOrder).onChange((value) => void update(() => (settings.randomOrder = value))),
			);
		new Setting(containerEl).setName(m.gradeNamesHeading).setDesc(m.gradeNamesDesc).setHeading();
		const gradeFieldName = { again: m.gradeAgainName, hard: m.gradeHardName, good: m.gradeGoodName, easy: m.gradeEasyName };
		for (const grade of GRADES) {
			new Setting(containerEl)
				.setName(gradeFieldName[grade])
				.addText((text) =>
					text.setPlaceholder(m[grade]).setValue(settings.gradeNames[grade]).onChange((value) => {
						const v = value.trim();
						if (v === settings.gradeNames[grade]) return;
						void update(() => (settings.gradeNames[grade] = v));
					}),
				);
		}
		new Setting(containerEl)
			.setName(m.tagsName)
			.setDesc(m.tagsDesc)
			.addText((text) =>
				text
					.setPlaceholder(m.tagsPlaceholder)
					.setValue(settings.tags.join(", "))
					.onChange((value) => void update(() => (settings.tags = parseTagList(value)))),
			);
		new Setting(containerEl)
			.setName(m.foldersName)
			.setDesc(m.foldersDesc)
			.addTextArea((text) =>
				text
					.setPlaceholder("Templates\nArchive/old")
					.setValue(settings.excludedFolders.join("\n"))
					.onChange((value) => void update(() => (settings.excludedFolders = parseFolderList(value)))),
			);
		new Setting(containerEl)
			.setName(m.excludedTagsName)
			.setDesc(m.excludedTagsDesc)
			.addText((text) =>
				text
					.setPlaceholder(m.excludedTagsPlaceholder)
					.setValue(settings.excludedTags.join(", "))
					.onChange((value) => void update(() => (settings.excludedTags = parseTagList(value)))),
			);

		new Setting(containerEl).setName(m.advancedHeading).setHeading();
		lineSetting(
			m.separatorName,
			m.separatorDesc(DEFAULT_SETTINGS.separator),
			() => settings.separator,
			(v) => (settings.separator = v),
		);
		lineSetting(
			m.stopName,
			m.stopDesc(DEFAULT_SETTINGS.stop),
			() => settings.stop,
			(v) => (settings.stop = v),
		);
		new Setting(containerEl)
			.setName(m.excludeName)
			.setDesc(m.excludeDesc(DEFAULT_SETTINGS.exclude))
			.addText((text) =>
				text.setValue(settings.exclude).onChange((value) => {
					const v = value.trim();
					if (v === settings.exclude) return;
					void update(() => (settings.exclude = v));
					reloadMarker();
				}),
			);
		new Setting(containerEl)
			.setName(m.hideInlineChildrenName)
			.setDesc(m.hideInlineChildrenDesc)
			.addToggle((toggle) =>
				toggle.setValue(settings.hideChildrenUnderInlineAnswer).onChange((value) => {
					void update(() => (settings.hideChildrenUnderInlineAnswer = value));
					reloadMarker();
				}),
			);
		const fsrs = this.plugin.data.fsrs;
		const day = (ms: number) => dayKey(ms);
		new Setting(containerEl).setName(m.fsrsParamsName).setDesc(describeParams(fsrs.current, day, m));
		new Setting(containerEl)
			.setName(m.fsrsAutoName)
			.setDesc(m.fsrsAutoDesc)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.data.settings.autoOptimize).onChange(async (value) => {
					this.plugin.data.settings.autoOptimize = value;
					await this.plugin.save();
					this.display();
				}),
			);
		new Setting(containerEl).setName(m.fsrsLastName).setDesc(describeAuto(fsrs.auto, this.plugin.data.settings.autoOptimize, day, m));
		new Setting(containerEl)
			.setName(m.fsrsResetName)
			.setDesc(m.fsrsResetDesc)
			.addButton((button) =>
				button
					.setButtonText(m.fsrsResetButton)
					.setDisabled(fsrs.current === null)
					.onClick(() => void this.plugin.resetFsrs().then(() => this.display())),
			);
		if (fsrs.previous !== null) {
			new Setting(containerEl)
				.setName(m.fsrsPreviousName)
				.setDesc(m.fsrsPreviousDesc(m.paramsOptimizedBare(fsrs.previous.model, day(fsrs.previous.at), fsrs.previous.items)))
				.addButton((button) => button.setButtonText(m.fsrsSwapButton).onClick(() => void this.plugin.swapFsrs().then(() => this.display())));
		}
	}
}
