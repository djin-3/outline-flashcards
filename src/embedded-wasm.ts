// The optimizer's wasm (1.4 MB) is inside main.js, because Obsidian installs
// only main.js, manifest.json and styles.css. esbuild's `base64` loader turns
// the file into a string and wraps it in a function that runs on the first
// import. Nothing decodes it while the plugin loads: the dynamic import below
// is the only caller, and it runs when an optimization starts.
//
// Decoding uses the platform's `atob` (native). esbuild's own `binary` loader
// decodes in JavaScript and took 1.3 s for this file on a desktop, with no
// chance to yield to the screen, so it is not used.
export async function readEmbeddedWasm(): Promise<ArrayBuffer> {
	const loaded = (await import("../node_modules/@open-spaced-repetition/binding-wasm32-wasip1/fsrs-binding.wasm32-wasip1.wasm")) as unknown as { default: string };
	return base64ToBytes(loaded.default);
}

export function base64ToBytes(base64: string): ArrayBuffer {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes.buffer;
}
