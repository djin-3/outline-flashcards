import { describe, expect, it } from "vitest";
import { ERROR_KEEP_LINES, ERROR_MAX_LINES, REVIEW_KEEP_MS, REVIEW_MAX_LINES, TRIM_EVERY_MS, capReviewLog, mergeTrim, trimDue, trimErrorLog, trimReviewLog } from "../src/log-trim";
import { type LogEntry, parseReviewLog } from "../src/review-log";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 27);
const e = (k: string, daysAgo: number, s: LogEntry["s"] = 2): LogEntry => ({ k: k as LogEntry["k"], t: NOW - daysAgo * DAY, r: 3, s });
/** A card's whole history: new first, then reviews, `daysAgo` for each. */
const card = (k: string, ...daysAgo: number[]): LogEntry[] => daysAgo.map((d, i) => e(k, d, i === 0 ? 0 : i === 1 ? 1 : 2));

describe("trimReviewLog: whole cards, by last activity", () => {
	it("keeps everything when every card was reviewed in the last two years", () => {
		const entries = [...card("a", 600, 400, 100), ...card("b", 30, 2)];
		const t = trimReviewLog(entries, NOW);
		expect(t.keep).toEqual(entries);
		expect(t).toMatchObject({ droppedCards: 0, droppedEntries: 0 });
	});

	it("keeps a card's whole history while it is still being reviewed, however old its start", () => {
		const entries = card("old-but-alive", 1500, 900, 400, 3);
		expect(trimReviewLog(entries, NOW).keep).toEqual(entries);
	});

	it("drops a card whose last rating is over two years old, all of it, and nothing else", () => {
		const dead = card("dead", 900, 800);
		const alive = card("alive", 50, 10);
		const t = trimReviewLog([...dead, ...alive], NOW);
		expect(t.keep).toEqual(alive);
		expect(t).toMatchObject({ droppedCards: 1, droppedEntries: 2 });
	});

	it("never cuts the old end of a card's history (that would turn a usable card into a useless one)", () => {
		const entries = [...card("a", 1000, 900, 20), ...card("b", 800, 790)];
		const t = trimReviewLog(entries, NOW);
		const forA = t.keep.filter((x) => x.k === "a");
		expect(forA).toEqual(card("a", 1000, 900, 20));
		expect(forA[0]?.s).toBe(0); // still starts on the new card
	});

	it("is exactly two years: a last rating 730 days ago stays, 731 goes", () => {
		expect(trimReviewLog(card("edge", 730), NOW).keep).toHaveLength(1);
		expect(trimReviewLog(card("edge", 731), NOW).keep).toHaveLength(0);
		expect(REVIEW_KEEP_MS).toBe(730 * DAY);
	});

	it("keeps the original line order", () => {
		const entries = [e("a", 5), e("b", 4), e("a", 3), e("c", 900), e("b", 2)];
		expect(trimReviewLog(entries, NOW).keep.map((x) => x.k)).toEqual(["a", "b", "a", "b"]);
	});

	it("does not mutate its input", () => {
		const entries = [...card("a", 900, 800), ...card("b", 5)];
		const copy = structuredClone(entries);
		trimReviewLog(entries, NOW);
		expect(entries).toEqual(copy);
	});

	it("over the line cap, drops cards that cannot be trained on first, then the least recently reviewed", () => {
		// 4 cards of 30,000 lines each = 120,000 > 100,000: one card must go, then no more.
		const big = (k: string, lastDaysAgo: number, firstS: LogEntry["s"]) =>
			Array.from({ length: 30_000 }, (_, i) => e(k, lastDaysAgo + (29_999 - i) * 0.01, i === 0 ? firstS : 2));
		const entries = [...big("midlife", 5, 2), ...big("stale", 300, 0), ...big("fresh1", 1, 0), ...big("fresh2", 2, 0)];
		const t = trimReviewLog(entries, NOW);
		expect(t.keep.length).toBeLessThanOrEqual(REVIEW_MAX_LINES);
		expect(new Set(t.keep.map((x) => x.k))).toEqual(new Set(["stale", "fresh1", "fresh2"]));
		expect(t.droppedCards).toBe(1);
	});

	it("over the cap with all cards trainable, drops the least recently reviewed first", () => {
		const big = (k: string, lastDaysAgo: number) => Array.from({ length: 30_000 }, (_, i) => e(k, lastDaysAgo + (29_999 - i) * 0.01, i === 0 ? 0 : 2));
		const t = trimReviewLog([...big("a", 400), ...big("b", 100), ...big("c", 10), ...big("d", 200)], NOW);
		expect(new Set(t.keep.map((x) => x.k))).toEqual(new Set(["b", "c", "d"]));
	});

	it("tells a card's first rating by time, not by file order", () => {
		// "m": the later rating is written first in the file, but its earliest rating was on a new card.
		const m = [e("m", 10, 2), e("m", 50, 0)];
		// "u": really starts mid-life, so it cannot be trained on.
		const u = [e("u", 60, 2), e("u", 5, 2)];
		const filler = Array.from({ length: REVIEW_MAX_LINES - 3 }, (_, i) => e("filler", 1 + (i % 7) * 0.1, i === 0 ? 0 : 2));
		// 1 line over the cap: dropping "u" (2 lines) is enough, and it goes before "m" although "m" was reviewed less recently.
		const t = trimReviewLog([...m, ...u, ...filler], NOW);
		const kept = new Set<string>(t.keep.map((x) => x.k));
		expect(kept.has("m")).toBe(true);
		expect(kept.has("u")).toBe(false);
	});

	it("survives an empty log", () => {
		expect(trimReviewLog([], NOW)).toEqual({ keep: [], droppedCards: 0, droppedEntries: 0 });
	});
});

describe("trimErrorLog: the last few hundred lines", () => {
	const text = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ n: i })).join("\n") + "\n";

	it("leaves a short log alone", () => {
		expect(trimErrorLog(text(ERROR_MAX_LINES))).toBeNull();
		expect(trimErrorLog("")).toBeNull();
	});

	it("keeps the last 300 lines once it passes 600, newest last, ending with a newline", () => {
		const out = trimErrorLog(text(ERROR_MAX_LINES + 1));
		expect(out).not.toBeNull();
		const lines = (out ?? "").trimEnd().split("\n");
		expect(lines).toHaveLength(ERROR_KEEP_LINES);
		expect(lines.at(-1)).toBe(JSON.stringify({ n: ERROR_MAX_LINES }));
		expect(lines[0]).toBe(JSON.stringify({ n: ERROR_MAX_LINES + 1 - ERROR_KEEP_LINES }));
		expect(out?.endsWith("\n")).toBe(true);
	});

	it("ignores blank lines and a missing final newline", () => {
		const out = trimErrorLog(text(700).replace(/\n$/, "") + "\n\n\n");
		expect((out ?? "").trimEnd().split("\n")).toHaveLength(ERROR_KEEP_LINES);
	});
});

describe("trimDue: how often the trim runs", () => {
	it("runs when never done, then at most once a week", () => {
		expect(trimDue(NOW, 0)).toBe(true);
		expect(trimDue(NOW, NOW - TRIM_EVERY_MS + 1)).toBe(false);
		expect(trimDue(NOW, NOW - TRIM_EVERY_MS)).toBe(true);
	});

	it("treats a time in the future (clock set back) as due, so it cannot stall for years", () => {
		expect(trimDue(NOW, NOW + 400 * DAY)).toBe(true);
	});
});

describe("a trimmed log still parses as the same entries", () => {
	it("round trips through the file text", () => {
		const entries = [...card("a", 5, 4, 2), ...card("b", 1)];
		const text = trimReviewLog(entries, NOW).keep.map((x) => JSON.stringify(x) + "\n").join("");
		expect(parseReviewLog(text).entries).toEqual(entries);
	});
});

describe("capReviewLog: the size bound alone", () => {
	it("leaves a log under the cap as it is", () => {
		const entries = [...card("a", 5, 4), ...card("b", 3)];
		expect(capReviewLog(entries, 10)).toEqual({ keep: entries, droppedCards: 0, droppedEntries: 0 });
	});

	it("drops whole cards, untrainable first then least recent, until it fits", () => {
		const entries = [...card("old", 300, 290, 280), ...card("new", 3, 2, 1), ...[e("mid", 100, 2), e("mid", 20, 2)]];
		const c = capReviewLog(entries, 6);
		expect(c.keep.map((x) => x.k)).toEqual(["old", "old", "old", "new", "new", "new"]);
		expect(c.droppedCards).toBe(1);
	});
});

describe("mergeTrim: the log changed between the read and the write", () => {
	const retrim = (text: string) => `retrimmed(${text})`;

	it("unchanged: writes the trim as computed", () => {
		expect(mergeTrim("a\nb\n", "a\nb\n", "b\n", retrim)).toBe("b\n");
	});

	it("lines appended since: keeps them after the trimmed text", () => {
		expect(mergeTrim("a\nb\n", "a\nb\nc\n", "b\n", retrim)).toBe("b\nc\n");
	});

	it("anything else (an undo removed a line): trims the current text again", () => {
		expect(mergeTrim("a\nb\n", "a\n", "b\n", retrim)).toBe("retrimmed(a\n)");
	});
});
