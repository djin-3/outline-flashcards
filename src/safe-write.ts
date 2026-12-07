// Replace a file in the plugin folder so that a crash at any step leaves the
// old content or the new content, never a missing or half-written file.
//
//   1. write `path.tmp`, read it back and compare
//   2. rename `path` to `path.bak`
//   3. rename `path.tmp` to `path`
//   4. remove `path.bak`
//
// If the app stops after step 2, `path` is missing and `path.bak` holds the
// whole old file; `recoverFile` puts it back. Run it before anything appends,
// or a new `path` would hide the backup.

/** The part of vault.adapter this needs, so tests can use a fake with failures. */
export type FileAdapter = {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	remove(path: string): Promise<void>;
};

const tmpOf = (path: string) => `${path}.tmp`;
const bakOf = (path: string) => `${path}.bak`;

/** Finishes or undoes an interrupted `replaceFile`. Safe to run any time. */
export async function recoverFile(a: FileAdapter, path: string): Promise<void> {
	const tmp = tmpOf(path);
	const bak = bakOf(path);
	if (!(await a.exists(path)) && (await a.exists(bak))) await a.rename(bak, path);
	if (!(await a.exists(path))) {
		// No file and no backup: nothing to protect, a leftover .tmp may be half written.
		if (await a.exists(tmp)) await a.remove(tmp);
		return;
	}
	if (await a.exists(tmp)) await a.remove(tmp);
	if (await a.exists(bak)) await a.remove(bak);
}

/** Replaces `path` with `content`. Throws, leaving the old file in place, if the copy does not read back. */
export async function replaceFile(a: FileAdapter, path: string, content: string): Promise<void> {
	await recoverFile(a, path);
	const tmp = tmpOf(path);
	await a.write(tmp, content);
	if ((await a.read(tmp)) !== content) {
		await a.remove(tmp);
		throw new Error(`${tmp} did not read back the same; ${path} was left as it was`);
	}
	const had = await a.exists(path);
	if (had) await a.rename(path, bakOf(path));
	await a.rename(tmp, path);
	// The new file is in place; a backup that cannot be removed now is cleaned up by the next recoverFile.
	if (had) await a.remove(bakOf(path)).catch(() => undefined);
}

/** Runs jobs one after another. A failed job rejects its own caller only. */
export class SerialLock {
	private tail: Promise<void> = Promise.resolve();

	run<T>(work: () => Promise<T>): Promise<T> {
		const result = this.tail.then(work);
		this.tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
}
