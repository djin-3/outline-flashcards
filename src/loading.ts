// Timing helpers for "the index is still reading" feedback. No Obsidian imports.

/** Wait this long before a Notice, so a short ready() does not flash one. */
export const LOADING_NOTICE_MS = 300;

/**
 * Calls `fn` at once on the first update, then at most once per `ms` with the
 * latest value. `flush` delivers the latest value now.
 */
export function throttle<T>(fn: (value: T) => void, ms: number): { update: (value: T) => void; flush: () => void } {
	let latest: T;
	let has = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let started = false;
	return {
		update(value) {
			latest = value;
			has = true;
			if (!started) {
				started = true;
				fn(value);
				return;
			}
			timer ??= setTimeout(() => {
				timer = null;
				fn(latest);
			}, ms);
		},
		flush() {
			if (timer != null) {
				clearTimeout(timer);
				timer = null;
			}
			if (has) fn(latest);
		},
	};
}

/**
 * Runs `work`. If it is still pending after `ms`, calls `onSlow`, whose return
 * value is run when `work` settles (success or failure).
 */
export async function afterIfSlow<T>(work: Promise<T>, ms: number, onSlow: () => () => void): Promise<T> {
	let stop: (() => void) | undefined;
	const timer = setTimeout(() => {
		stop = onSlow();
	}, ms);
	try {
		return await work;
	} finally {
		clearTimeout(timer);
		stop?.();
	}
}

/** Fills a already-open "loading" deck picker, or leaves it alone if it was closed. */
export async function revealDeckWhenReady(args: {
	load: () => Promise<void>;
	stillOpen: () => boolean;
	showRows: () => void;
	showError: (message: string) => void;
	errorText: (error: unknown) => string;
}): Promise<"filled" | "closed" | "error"> {
	try {
		await args.load();
		if (!args.stillOpen()) return "closed";
		args.showRows();
		return "filled";
	} catch (error) {
		if (!args.stillOpen()) return "closed";
		args.showError(args.errorText(error));
		return "error";
	}
}

export function errorTextOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
