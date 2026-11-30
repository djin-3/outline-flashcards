// Timing helpers for "the index is still reading" feedback. No Obsidian imports.

/** Wait this long before a Notice, so a short ready() does not flash one. */
export const LOADING_NOTICE_MS = 300;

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
