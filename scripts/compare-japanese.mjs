// Usage: node scripts/compare-japanese.mjs <git-ref>
// Lists every piece of string/template-literal text containing Japanese in src/*.ts at <git-ref> and in the
// working tree, and shows which pieces are only on one side. Used to show that the Japanese text the plugin
// displays did not change when strings moved into src/i18n.ts. Comments are ignored.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

const ref = process.argv[2];
if (!ref) throw new Error("give a git ref");
const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

function pieces(source, name) {
	const out = [];
	const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
	const visit = (node) => {
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
			if (JAPANESE.test(node.text)) out.push(node.text);
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return out;
}

const names = readdirSync("src").filter((n) => n.endsWith(".ts"));
const oldPieces = [];
for (const n of execFileSync("git", ["ls-tree", "--name-only", ref, "src/"], { encoding: "utf8" }).split("\n").filter((l) => l.endsWith(".ts"))) {
	oldPieces.push(...pieces(execFileSync("git", ["show", `${ref}:${n}`], { encoding: "utf8" }), n));
}
const newByFile = {};
const newPieces = [];
for (const n of names) {
	const p = pieces(readFileSync(`src/${n}`, "utf8"), n);
	if (p.length) newByFile[n] = p.length;
	newPieces.push(...p);
}
const oldSet = new Set(oldPieces);
const newSet = new Set(newPieces);
const onlyOld = [...oldSet].filter((x) => !newSet.has(x));
const onlyNew = [...newSet].filter((x) => !oldSet.has(x));
console.log(`old: ${oldPieces.length} pieces (${oldSet.size} distinct); new: ${newPieces.length} pieces (${newSet.size} distinct)`);
console.log("files with Japanese literals now:", JSON.stringify(newByFile));
console.log(`only in old (${onlyOld.length}):`, onlyOld);
console.log(`only in new (${onlyNew.length}):`, onlyNew);
process.exitCode = onlyOld.length + onlyNew.length === 0 ? 0 : 1;
