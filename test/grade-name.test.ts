import { describe, expect, it } from "vitest";
import { parseData } from "../src/data";
import { EN, JA } from "../src/i18n";
import { EMPTY_GRADE_NAMES, gradeName } from "../src/schedule";

describe("gradeName", () => {
	it("uses the language default when the custom name is empty or only whitespace", () => {
		expect(gradeName("again", EMPTY_GRADE_NAMES, JA)).toBe("分からない");
		expect(gradeName("hard", EMPTY_GRADE_NAMES, JA)).toBe("難しい");
		expect(gradeName("good", EMPTY_GRADE_NAMES, JA)).toBe("思い出せた");
		expect(gradeName("easy", EMPTY_GRADE_NAMES, JA)).toBe("簡単");
		expect(gradeName("again", EMPTY_GRADE_NAMES, EN)).toBe("Again");
		expect(gradeName("hard", EMPTY_GRADE_NAMES, EN)).toBe("Hard");
		expect(gradeName("good", EMPTY_GRADE_NAMES, EN)).toBe("Good");
		expect(gradeName("easy", EMPTY_GRADE_NAMES, EN)).toBe("Easy");
		expect(gradeName("again", { ...EMPTY_GRADE_NAMES, again: "   " }, JA)).toBe("分からない");
		expect(gradeName("good", { ...EMPTY_GRADE_NAMES, good: "\t" }, EN)).toBe("Good");
	});

	it("uses the custom name when one is set, and trims surrounding whitespace", () => {
		const custom = { again: "Nope", hard: "  Tough  ", good: "Got it", easy: "Easy+" };
		expect(gradeName("again", custom, JA)).toBe("Nope");
		expect(gradeName("hard", custom, EN)).toBe("Tough");
		expect(gradeName("good", custom, JA)).toBe("Got it");
		expect(gradeName("easy", custom, EN)).toBe("Easy+");
	});

	it("follows the language for any grade that is still empty", () => {
		const custom = { ...EMPTY_GRADE_NAMES, hard: "難しいまま" };
		expect(gradeName("again", custom, JA)).toBe("分からない");
		expect(gradeName("again", custom, EN)).toBe("Again");
		expect(gradeName("hard", custom, EN)).toBe("難しいまま");
	});
});

describe("parseData gradeNames", () => {
	it("is all empty when the field is missing, so defaults are not written in", () => {
		expect(parseData(undefined).settings.gradeNames).toEqual(EMPTY_GRADE_NAMES);
		expect(parseData({ settings: {} }).settings.gradeNames).toEqual(EMPTY_GRADE_NAMES);
		expect(parseData({ settings: { gradeNames: { again: "Nope" } } }).settings.gradeNames).toEqual({
			again: "Nope",
			hard: "",
			good: "",
			easy: "",
		});
	});

	it("trims stored names and treats whitespace or a non-string as empty", () => {
		expect(parseData({ settings: { gradeNames: { again: "  Nope  ", hard: "   ", good: 3, easy: "Easy+" } } }).settings.gradeNames).toEqual({
			again: "Nope",
			hard: "",
			good: "",
			easy: "Easy+",
		});
	});
});
