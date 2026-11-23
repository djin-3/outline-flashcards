/** Minimum wait after layout-ready so the first note can open before we scan. */
export const AFTER_LAYOUT_MS = 2000;
/** Deadline after that wait if the main thread stays busy. */
export const IDLE_TIMEOUT_MS = 1000;

export type IdleTimers = {
	idle?: (cb: () => void, opts?: { timeout: number }) => unknown;
	timeout: (cb: () => void, ms: number) => unknown;
};

function defaultTimers(): IdleTimers {
	const idle = globalThis.requestIdleCallback;
	return {
		idle: typeof idle === "function" ? idle.bind(globalThis) : undefined,
		timeout: globalThis.setTimeout.bind(globalThis),
	};
}

/**
 * Waits a fixed time after layout-ready, then runs `work` when the thread is
 * idle (or immediately if idle scheduling is missing). requestIdleCallback
 * alone is not enough: it can fire in a brief quiet gap before the first note
 * starts loading.
 */
export function scheduleIdle(work: () => void, timers: IdleTimers = defaultTimers()): void {
	timers.timeout(() => {
		if (timers.idle) timers.idle(() => work(), { timeout: IDLE_TIMEOUT_MS });
		else work();
	}, AFTER_LAYOUT_MS);
}
