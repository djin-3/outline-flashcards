// Copies the plugin files into release/ and zips them as outline-flashcards/.
// The fourth is the optimizer's wasm, taken from the npm package so it is exactly what was tested.
// The fifth, THIRD-PARTY-NOTICES.txt, travels with the wasm; Obsidian ignores it.
import { cpSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const WASM = "fsrs-binding.wasm32-wasip1.wasm";
const files = [
	["main.js", "main.js"],
	["manifest.json", "manifest.json"],
	["styles.css", "styles.css"],
	[`node_modules/@open-spaced-repetition/binding-wasm32-wasip1/${WASM}`, WASM],
	["THIRD-PARTY-NOTICES.txt", "THIRD-PARTY-NOTICES.txt"],
];
rmSync("release", { recursive: true, force: true });
mkdirSync("release/outline-flashcards", { recursive: true });
for (const [from, name] of files) {
	cpSync(from, `release/${name}`);
	cpSync(from, `release/outline-flashcards/${name}`);
}
const wasm = readFileSync(files[3][0]);
console.log(`${WASM}: ${wasm.length} bytes, sha256 ${createHash("sha256").update(wasm).digest("hex")}`);
// python3 zipfile: available where the zip CLI is not.
execFileSync("python3", ["-m", "zipfile", "-c", "outline-flashcards.zip", "outline-flashcards/"], { cwd: "release", stdio: "inherit" });
rmSync("release/outline-flashcards", { recursive: true });
