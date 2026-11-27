// Copies the three files Obsidian installs into release/ and zips them as outline-flashcards/.
// The optimizer's wasm and the third-party notices are inside main.js (the notices as its header comment).
import { cpSync, mkdirSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";

const files = ["main.js", "manifest.json", "styles.css"];
rmSync("release", { recursive: true, force: true });
mkdirSync("release/outline-flashcards", { recursive: true });
for (const name of files) {
	cpSync(name, `release/${name}`);
	cpSync(name, `release/outline-flashcards/${name}`);
}
console.log(`main.js: ${statSync("main.js").size} bytes`);
// python3 zipfile: available where the zip CLI is not.
execFileSync("python3", ["-m", "zipfile", "-c", "outline-flashcards.zip", "outline-flashcards/"], { cwd: "release", stdio: "inherit" });
rmSync("release/outline-flashcards", { recursive: true });
