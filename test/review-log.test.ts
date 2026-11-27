import { describe, expect, it } from "vitest";
import { type LogEntry, countEntries, logLine, parseReviewLog, trainingCsv } from "../src/review-log";

const e = (k: string, t: number, r: 1 | 2 | 3 | 4, s: 0 | 1 | 2 | 3): LogEntry => ({ k: k as LogEntry["k"], t, r, s });

describe("parseReviewLog", () => {
	it("reads what logLine writes, in order", () => {
		const entries = [e("abc123", 1000, 3, 0), e("abc123", 2000, 4, 1)];
		expect(parseReviewLog(entries.map(logLine).join(""))).toEqual({ entries, skipped: 0 });
	});

	it("counts bad lines instead of failing, and ignores blank lines and a missing final newline", () => {
		const good = logLine(e("abc123", 1000, 3, 0)).trim();
		const text = [
			good,
			"",
			"{not json",
			'{"k":"abc123","t":1,"r":5,"s":0}', // rating out of range
			'{"k":"abc123","t":1,"r":3,"s":9}', // state out of range
			'{"k":"abc123","t":"x","r":3,"s":0}', // time not a number
			'{"k":"bad key!","t":1,"r":3,"s":0}', // not a record key
			"[1,2,3]",
			"null",
			good,
		].join("\n");
		const r = parseReviewLog(text);
		expect(r.entries).toHaveLength(2);
		expect(r.skipped).toBe(7);
	});

	it("accepts legacy path#hash keys", () => {
		expect(parseReviewLog(logLine(e("notes/a, b.md#x1y2", 5, 2, 0))).entries).toHaveLength(1);
	});
});

describe("trainingCsv", () => {
	const rows = (csv: string) => csv.trimEnd().split("\n");

	it("groups by card, orders by time, and writes the optimizer's columns with duration 0", () => {
		const out = trainingCsv([e("bbb111", 3000, 3, 1), e("aaa111", 1000, 3, 0), e("bbb111", 1500, 1, 0), e("aaa111", 4000, 4, 1)]);
		expect(rows(out.csv)).toEqual([
			"card_id,review_time,review_rating,review_duration,review_state",
			"c0,1500,1,0,0",
			"c0,3000,3,0,1",
			"c1,1000,3,0,0",
			"c1,4000,4,0,1",
		]);
		expect(out).toMatchObject({ logEntries: 4, cards: 2, droppedCards: 0 });
	});

	it("drops a card whose earliest logged rating was not on a new card, and counts it", () => {
		const out = trainingCsv([e("old111", 1000, 3, 2), e("old111", 2000, 3, 2), e("new111", 1000, 3, 0), e("lrn111", 1000, 3, 1)]);
		expect(rows(out.csv)).toEqual(["card_id,review_time,review_rating,review_duration,review_state", "c0,1000,3,0,0"]);
		expect(out).toMatchObject({ cards: 1, droppedCards: 2 });
	});

	it("judges 'first' by time, not by the order lines were written", () => {
		const out = trainingCsv([e("abc123", 5000, 3, 2), e("abc123", 1000, 3, 0)]);
		expect(out.cards).toBe(1);
		expect(rows(out.csv)).toEqual(["card_id,review_time,review_rating,review_duration,review_state", "c0,1000,3,0,0", "c0,5000,3,0,2"]);
	});

	it("never puts a card key in the CSV, so a comma or quote in a path cannot break a row", () => {
		const out = trainingCsv([e('dir/a, "b".md#q1', 1000, 3, 0), e('dir/a, "b".md#q1', 9000, 3, 1)]);
		expect(out.csv).not.toContain("dir/");
		expect(rows(out.csv).every((line) => line.split(",").length === 5)).toBe(true);
	});

	it("gives an empty log only the header", () => {
		expect(trainingCsv([])).toEqual({ csv: "card_id,review_time,review_rating,review_duration,review_state\n", logEntries: 0, cards: 0, droppedCards: 0 });
	});
});

describe("countEntries", () => {
	it("counts lines that are not blank, without parsing them", () => {
		expect(countEntries("")).toBe(0);
		expect(countEntries("a\nb\n")).toBe(2);
		expect(countEntries("a\n\n  \nb")).toBe(2);
	});
});
