// Parse-time benchmark on synthetic notes. Run: npm run bench
// Each note: 10 groups × (1 parent card with empty answer + 4 child cards) = 50 cards,
// half with block ids, plus prose, a comment and a code block.
import { appendBlockId, dedupeAcrossNotes, parseCards, type Card } from "../src/parser.ts";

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

console.log(`node ${process.version}, ${process.platform}/${process.arch}`);
run(50, 20);
run(200, 10);
