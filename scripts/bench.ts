// Parse and scheduling benchmark on synthetic notes. Run: npm run bench (bundled by esbuild first).
// Each note: 10 groups × (1 parent card with empty answer + 4 child cards) = 50 cards,
// half with block ids, plus prose, a comment and a code block.
import { parseData } from "../src/data.ts";
import { appendBlockId, dedupeAcrossNotes, parseCards, type Card } from "../src/parser.ts";
import type { States } from "../src/records.ts";
import { GRADES, buildQueue, previewLabel, review } from "../src/schedule.ts";

function note(n: number): string {
	const out = ["---", "tags: [flashcards]", "---", `# ノート ${n}`, "", "説明の段落。".repeat(5), ""];
	for (let g = 0; g < 10; g++) {
		const pid = g % 2 === 0 ? ` ^p${n}x${g}` : "";
		out.push(`- グループ${g}の問題 ;;${pid}`);
		for (let c = 0; c < 4; c++) {
			const cid = c % 2 === 0 ? ` ^c${n}x${g}x${c}` : "";
			out.push(`\t- 子${g}-${c} の問題文 ;; 答え${c} %%メモ;;メモ%%${cid}`);
			out.push(`\t\t- 補足 ${c}`);
		}
		out.push("");
	}
	out.push("```", "- code ;; no", "```");
	return out.join("\n");
}

function median(xs: number[]): number {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)] ?? NaN;
}

function run(noteCount: number, rounds: number) {
	const notes = Array.from({ length: noteCount }, (_, i) => [`dir/n${i}.md`, note(i)] as const);
	const bytes = notes.reduce((n, [, t]) => n + t.length, 0);
	const times: number[] = [];
	const dedupeTimes: number[] = [];
	let cards = 0;
	for (let r = 0; r < rounds; r++) {
		const t0 = performance.now();
		const parsed = new Map<string, Card[]>(notes.map(([p, t]) => [p, parseCards(p, t)]));
		const t1 = performance.now();
		cards = dedupeAcrossNotes(parsed).length;
		const t2 = performance.now();
		times.push(t1 - t0);
		dedupeTimes.push(t2 - t1);
	}
	const [p, t] = notes[0] ?? ["", ""];
	const a0 = performance.now();
	for (let i = 0; i < 100; i++) appendBlockId({ content: t, question: "子9-3 の問題文", indent: 4, marker: ";;", newId: "zz9999" as never });
	const appendMs = (performance.now() - a0) / 100;
	console.log(
		`${noteCount} notes, ${cards} cards, ${(bytes / 1024).toFixed(0)} KiB chars | parse all: first ${times[0]?.toFixed(1)} ms, median ${median(times).toFixed(1)} ms (${rounds} rounds) | dedupe median ${median(dedupeTimes).toFixed(2)} ms | appendBlockId on one note ${appendMs.toFixed(3)} ms (${p})`,
	);
}

function time(rounds: number, f: () => void): number {
	const ts: number[] = [];
	for (let r = 0; r < rounds; r++) {
		const t0 = performance.now();
		f();
		ts.push(performance.now() - t0);
	}
	return median(ts);
}

/** 10k cards: every other card has an SM-2 record from 0.5 (half due now), the rest are new. */
function runScheduling() {
	const now = new Date(2026, 10, 20, 12, 0).getTime();
	const DAY = 86_400_000;
	const cards = dedupeAcrossNotes(new Map(Array.from({ length: 200 }, (_, i) => [`dir/n${i}.md`, parseCards(`dir/n${i}.md`, note(i))] as const)));
	const sm2: Record<string, unknown> = {};
	cards.forEach((c, i) => {
		if (i % 2 === 0) sm2[c.key] = { due: now + ((i % 7) - 3) * DAY, interval: 1 + (i % 30), ease: 1.3 + (i % 15) / 10, reps: 1 + (i % 5), lapses: i % 3 };
	});
	const migrateMs = time(10, () => parseData({ version: 2, states: sm2 }));
	const data = parseData({ version: 2, states: sm2 });
	const v3json = JSON.stringify(data);
	const v3 = JSON.parse(v3json);
	const loadV3Ms = time(10, () => parseData(v3));
	const states: States = data.states;
	let queued = 0;
	const queueMs = time(20, () => {
		const q = buildQueue(cards, states, now, 20);
		queued = q.due.length + q.fresh.length;
	});
	const recorded = cards.filter((c) => states[c.key]);
	const t0 = performance.now();
	for (const c of recorded) review(states[c.key], "good", now);
	const reviewUs = ((performance.now() - t0) / recorded.length) * 1000;
	const t1 = performance.now();
	for (const c of recorded.slice(0, 1000)) for (const g of GRADES) previewLabel(states[c.key], g, now);
	const previewUs = ((performance.now() - t1) / 1000) * 1000;
	console.log(
		`scheduling: ${cards.length} cards, ${recorded.length} records | load+migrate SM-2 median ${migrateMs.toFixed(1)} ms | load v3 median ${loadV3Ms.toFixed(1)} ms | v3 data.json ${(v3json.length / 1024).toFixed(0)} KiB vs SM-2 ${(JSON.stringify({ states: sm2 }).length / 1024).toFixed(0)} KiB | buildQueue median ${queueMs.toFixed(2)} ms (${queued} queued) | review() ${reviewUs.toFixed(1)} µs/card | 4 button previews ${previewUs.toFixed(1)} µs/card`,
	);
}

console.log(`node ${process.version}, ${process.platform}/${process.arch}`);
run(50, 20);
run(200, 10);
runScheduling();
