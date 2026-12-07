// In-memory cache of parsed cards per note. Reads with cachedRead only.
import type { IndexWarning } from "./i18n";
import { type Card, type Syntax, dedupeAcrossNotes, mayHaveCards, parseCards } from "./parser";

/** How many notes `ready()` / `reload()` may read at the same time. */
export const READ_CONCURRENCY = 8;

export type IndexedFile = {
	path: string;
	extension: string;
	stat: { mtime: number };
};

export type IndexVault = {
	getMarkdownFiles(): IndexedFile[];
	cachedRead(file: IndexedFile): Promise<string>;
};

type Entry = { mtime: number; cards: Card[] };

/** How far a full read has got, in notes. */
export type IndexProgress = { read: number; total: number };

async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) {
			const i = next++;
			const item = items[i];
			if (item === undefined) break;
			out[i] = await fn(item);
		}
	});
	await Promise.all(workers);
	return out;
}

export class CardIndex {
	private readonly notes = new Map<string, Entry>();
	/** Bumped per path so a slow read cannot overwrite a newer one. */
	private readonly generation = new Map<string, number>();
	private all: Card[] | null = null;
	private loading: Promise<void> | null = null;
	private settled = false;
	private failed = false;
	private lastProgress: IndexProgress | null = null;
	private readonly progressListeners = new Set<(p: IndexProgress) => void>();

	constructor(
		private readonly vault: IndexVault,
		private readonly syntax: () => Syntax,
		private readonly onWarn?: (warning: IndexWarning) => void,
	) {}

	/** True when the current full read has finished (success or failure). */
	isSettled(): boolean {
		return this.settled;
	}

	/** True while a full read started by `ready` or `reload` is in flight. */
	isLoading(): boolean {
		return this.loading !== null && !this.settled;
	}

	/** Calls `listener` on each note read during a full read, at once with the last value if one is running. Returns the unsubscribe. */
	onProgress(listener: (p: IndexProgress) => void): () => void {
		this.progressListeners.add(listener);
		if (this.lastProgress) listener(this.lastProgress);
		return () => {
			this.progressListeners.delete(listener);
		};
	}

	private emitProgress(p: IndexProgress) {
		this.lastProgress = p;
		for (const listener of this.progressListeners) listener(p);
	}

	/** Reads every note once. Later calls reuse the result until `reload`. A failed read can be retried. */
	ready(): Promise<void> {
		if (this.loading && !this.failed) return this.loading;
		this.loading = this.readAll();
		return this.loading;
	}

	/** Drops everything and reads the whole vault again (e.g. card syntax changed). */
	reload(): Promise<void> {
		this.loading = this.readAll();
		return this.loading;
	}

	private async readAll() {
		this.settled = false;
		this.failed = false;
		this.notes.clear();
		this.all = null;
		this.lastProgress = null;
		try {
			const files = this.vault.getMarkdownFiles();
			let read = 0;
			const total = files.length;
			this.emitProgress({ read, total });
			const results = await mapPool(files, READ_CONCURRENCY, async (f) => {
				const ok = await this.read(f);
				read += 1;
				this.emitProgress({ read, total });
				return ok;
			});
			const failed = results.filter((ok) => !ok).length;
			if (failed > 0) this.onWarn?.({ kind: "some", count: failed });
			this.settled = true;
		} catch (error) {
			this.failed = true;
			this.settled = true;
			throw error;
		}
	}

	/** Re-reads one note if it changed since the cached read. */
	async update(file: IndexedFile): Promise<void> {
		if (file.extension !== "md") return;
		if (this.notes.get(file.path)?.mtime === file.stat.mtime) return;
		if (!(await this.read(file))) this.onWarn?.({ kind: "one", path: file.path });
	}

	remove(path: string) {
		this.generation.set(path, (this.generation.get(path) ?? 0) + 1);
		if (this.notes.delete(path)) this.all = null;
	}

	/** Legacy ids contain the path, so a renamed note is parsed again. */
	async rename(file: IndexedFile, oldPath: string) {
		this.remove(oldPath);
		await this.update(file);
	}

	private async read(file: IndexedFile): Promise<boolean> {
		const gen = (this.generation.get(file.path) ?? 0) + 1;
		this.generation.set(file.path, gen);
		try {
			const text = await this.vault.cachedRead(file);
			if (this.generation.get(file.path) !== gen) return true;
			const syntax = this.syntax();
			const cards = mayHaveCards(text, syntax) ? parseCards(file.path, text, syntax) : [];
			this.notes.set(file.path, { mtime: file.stat.mtime, cards });
			this.all = null;
			return true;
		} catch (error) {
			console.error(`Outline Flashcards: failed to read ${file.path}`, error);
			return false;
		}
	}

	/** Every parsed card, duplicates included (for record clean-up). */
	everyCard(): Card[] {
		return [...this.notes.values()].flatMap((e) => e.cards);
	}

	/** Every card in the vault, block-id duplicates removed (first by path wins). */
	cards(): Card[] {
		this.all ??= dedupeAcrossNotes(new Map([...this.notes].map(([path, e]) => [path, e.cards])));
		return this.all;
	}
}
