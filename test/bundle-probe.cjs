// Child process for bundle.test.ts. Loads the BUILT main.js in a clean Node against a stub of
// the Obsidian API (real files for the adapter), and reports what the load and one automatic
// optimization did. Nothing here is Obsidian itself.
const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");

const [PLUGIN_DIR, REPO] = process.argv.slice(2); // PLUGIN_DIR: .../.obsidian/plugins/outline-flashcards
const root = path.dirname(path.dirname(path.dirname(PLUGIN_DIR)));
const rel = (p) => path.join(root, p);

// What counts as "decoding the embedded wasm": a 1 MB+ Uint8Array being made, or a wasm compile.
const seen = { bigArrays: 0, compiles: 0 };
globalThis.Uint8Array = new Proxy(Uint8Array, {
	construct(target, args, newTarget) {
		if (typeof args[0] === "number" && args[0] > 1_000_000) seen.bigArrays++;
		return Reflect.construct(target, args, newTarget);
	},
});
const compile = WebAssembly.compile.bind(WebAssembly);
WebAssembly.compile = (bytes) => (seen.compiles++, compile(bytes));

const notices = [];
// Anything a plugin calls on a UI component: chainable, and it ends nowhere.
const chain = () => new Proxy(function () {}, { get: (_t, key) => (key === "then" ? undefined : chain()), apply: () => chain() });
const seen_ui = { ribbon: null, commands: [], settings: [] };
class FakeSetting {
	constructor() { this.entry = { name: null, desc: null, heading: false }; seen_ui.settings.push(this.entry); }
	setName(n) { this.entry.name = n; return this; }
	setDesc(d) { this.entry.desc = d; return this; }
	setHeading() { this.entry.heading = true; return this; }
	addText(cb) { cb(chain()); return this; } addTextArea(cb) { cb(chain()); return this; } addToggle(cb) { cb(chain()); return this; } addButton(cb) { cb(chain()); return this; }
}
let settingTab = null;
class FakeEl { empty() {} hide() {} setAttribute() {} createEl() { return new FakeEl(); } createDiv() { return new FakeEl(); } createSpan() { return new FakeEl(); } addEventListener() {} addClass() {} setText() {} }
class Plugin {
	constructor(app, manifest) { this.app = app; this.manifest = manifest; }
	async loadData() { return null; }
	async saveData(d) { this._saved = JSON.parse(JSON.stringify(d)); }
	addRibbonIcon(_icon, title) { seen_ui.ribbon = title; return new FakeEl(); } addCommand(c) { seen_ui.commands.push(c.name); } addSettingTab(tab) { settingTab = tab; } registerEditorExtension() {} register() {} registerEvent() {} registerInterval() {}
}
class Notice { constructor(m) { notices.push(m); } }
global.window = globalThis;
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "node-probe" }, configurable: true });
const stub = {
	Plugin, Modal: class {}, Notice, PluginSettingTab: class { constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = new FakeEl(); } }, Setting: FakeSetting, App: class {}, MarkdownView: class {}, TFile: class {}, TAbstractFile: class {},
	Component: class {}, MarkdownRenderer: { render() {} }, setIcon() {}, debounce: (fn) => fn, normalizePath: (p) => p.replace(/\/+/g, "/"), getAllTags: () => [],
	Platform: { isMobile: false, isIosApp: false, isAndroidApp: false, isPhone: false },
	// Obsidian 1.8+ has getLanguage(); older versions only have moment.locale(). PROBE_OLD_OBSIDIAN=1 plays the old one.
	...(process.env.PROBE_OLD_OBSIDIAN ? {} : { getLanguage: () => process.env.PROBE_LANGUAGE ?? "en" }),
	moment: { locale: () => process.env.PROBE_LANGUAGE ?? "en" },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
	if (request === "obsidian") return stub;
	if (request.startsWith("@codemirror/")) return origLoad.call(this, require.resolve(request, { paths: [REPO] }), ...rest);
	return origLoad.call(this, request, ...rest);
};

const adapter = {
	exists: async (p) => fs.existsSync(rel(p)),
	read: async (p) => fs.readFileSync(rel(p), "utf8"),
	write: async (p, s) => fs.writeFileSync(rel(p), s),
	append: async (p, s) => fs.appendFileSync(rel(p), s),
	rename: async (a, b) => fs.renameSync(rel(a), rel(b)),
	remove: async (p) => fs.rmSync(rel(p)),
	// The bundle must not ask for a wasm file any more.
	readBinary: async (p) => { throw new Error("readBinary was called: " + p); },
};
const app = { vault: { adapter, configDir: ".obsidian", getAbstractFileByPath: () => null, getMarkdownFiles: () => [] }, metadataCache: {}, workspace: { onLayoutReady() {} } };
const manifest = { ...JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "manifest.json"), "utf8")), dir: ".obsidian/plugins/outline-flashcards" };

(async () => {
	const out = {};
	let t = process.hrtime.bigint();
	const ms = () => { const n = process.hrtime.bigint(); const d = Number(n - t) / 1e6; t = n; return d; };
	const Cls = require(path.join(PLUGIN_DIR, "main.js")).default;
	out.requireMs = ms();
	const plugin = new Cls(app, manifest);
	await plugin.onload();
	await plugin.logLock;
	out.onloadMs = ms();
	out.afterLoad = { ...seen };
	await plugin.autoOptimizeIfDue();
	out.optimizeMs = ms();
	out.afterRun = { ...seen };
	settingTab.display();
	out.ui = seen_ui;
	out.auto = plugin.data.fsrs.auto;
	out.weights = plugin.data.fsrs.current?.weights ?? null;
	out.notices = notices;
	console.log("PROBE " + JSON.stringify(out));
})().catch((e) => { console.error("PROBE FAILED", e); process.exit(1); });
