// The window for 係数を最適化: working, result with a confirm step, or the failure.
import { App, Modal } from "obsidian";
import { type FsrsParams, MIN_ITEMS, RECOMMENDED_ITEMS } from "./fsrs-params";
import { type OptimizeResult, type Stage, WASM_FILE } from "./optimizer";

const STAGE_LABEL: Record<Stage, string> = {
	log: "復習ログの読み込み",
	other: "想定外の場所",
	read: `${WASM_FILE} の読み込み`,
	compile: "wasm のコンパイル",
	load: "計算部品の読み込み",
	instantiate: "計算部品の起動",
	convert: "復習ログの変換",
	train: "学習の計算",
};

export function stageLabel(stage: Stage): string {
	return STAGE_LABEL[stage];
}

export class OptimizeModal extends Modal {
	constructor(
		app: App,
		/** Weights in use now (null = defaults), shown next to the new ones. */
		private readonly shownWeights: readonly number[],
		private readonly onSave: (next: Omit<FsrsParams, "at">) => void,
	) {
		super(app);
	}

	onOpen() {
		this.modalEl.addClass("outline-flashcards-optimize");
		this.titleEl.setText("FSRS の係数を最適化");
	}

	onClose() {
		this.contentEl.empty();
	}

	showWorking() {
		this.contentEl.empty();
		this.contentEl.createEl("p", { text: "計算中です。数秒かかることがあり、その間は画面が止まって見えることがあります。" });
	}

	showFailure(stage: Stage, message: string) {
		const el = this.contentEl;
		el.empty();
		el.createEl("p", { cls: "outline-flashcards-optimize-warn", text: `最適化に失敗しました（${stageLabel(stage)}）。` });
		el.createEl("p", { text: `理由: ${message}` });
		if (stage === "read" || stage === "compile") {
			el.createEl("p", { text: `プラグインのフォルダに ${WASM_FILE} が、元のファイルと同じ大きさで入っているか確かめてください。` });
		}
		el.createEl("p", { cls: "outline-flashcards-optimize-note", text: "詳しくは、プラグインのフォルダの error-log.jsonl と、開発者コンソール（Ctrl+Shift+I）の赤い行を見てください。" });
		this.addButtons([{ text: "閉じる", run: () => this.close() }]);
	}

	showResult(result: OptimizeResult) {
		const el = this.contentEl;
		el.empty();
		const { log } = result;
		if (result.kind === "no-data") {
			el.createEl("p", { text: "学習に使える記録がまだありません。" });
			el.createEl("p", { cls: "outline-flashcards-optimize-note", text: this.logSummary(log) });
			this.addButtons([{ text: "閉じる", run: () => this.close() }]);
			return;
		}
		el.createEl("p", { text: `学習に使える復習は ${result.items} 件です。` });
		el.createEl("p", { cls: "outline-flashcards-optimize-note", text: this.logSummary(log) });
		if (result.kind === "skipped") {
			el.createEl("p", {
				cls: "outline-flashcards-optimize-warn",
				text: `記録が少ないため（目安は約 ${MIN_ITEMS} 件以上）学習は行われず、既定の係数が返ってきました。保存しても既定と同じなので、保存できません。`,
			});
			this.addButtons([{ text: "閉じる", run: () => this.close() }]);
			return;
		}
		if (result.items < RECOMMENDED_ITEMS) {
			el.createEl("p", {
				cls: "outline-flashcards-optimize-warn",
				text: `記録が ${result.items} 件と少なめです。数百件以上あると安定します。少ないうちは係数が偏ることがあります。`,
			});
		}
		el.createEl("p", { text: "保存すると、次の評価から新しい係数を使います。すでに付いたカードの期限は変わりません。" });
		this.renderWeights(el, result.weights);
		this.addButtons([
			{ text: "保存しない", run: () => this.close() },
			{
				text: "保存",
				cta: true,
				run: () => {
					this.close();
					this.onSave({ model: "FSRS-6", weights: result.weights, items: result.items });
				},
			},
		]);
	}

	private logSummary(log: OptimizeResult["log"]): string {
		const parts = [`復習ログ ${log.logEntries} 行、学習に使うカード ${log.cards} 枚。`];
		if (log.droppedCards > 0) parts.push(`途中から記録が始まったカード ${log.droppedCards} 枚は使っていません。`);
		if (log.badLines > 0) parts.push(`読めなかった行が ${log.badLines} 行ありました（飛ばしています）。`);
		return parts.join("");
	}

	private renderWeights(el: HTMLElement, next: readonly number[]) {
		const details = el.createEl("details", { cls: "outline-flashcards-optimize-weights" });
		details.createEl("summary", { text: `係数を見る（${next.length} 個）` });
		const table = details.createEl("table");
		const head = table.createEl("tr");
		for (const label of ["番号", "今", "新"]) head.createEl("th", { text: label });
		next.forEach((value, i) => {
			const row = table.createEl("tr");
			row.createEl("td", { text: `w${i}` });
			row.createEl("td", { text: String(this.shownWeights[i] ?? "") });
			row.createEl("td", { text: String(value) });
		});
	}

	private addButtons(buttons: { text: string; cta?: boolean; run: () => void }[]) {
		const actions = this.contentEl.createDiv({ cls: "outline-flashcards-actions" });
		for (const b of buttons) {
			const btn = actions.createEl("button", { text: b.text, cls: b.cta ? "mod-cta" : undefined, attr: { type: "button" } });
			btn.addEventListener("click", b.run);
		}
	}
}
