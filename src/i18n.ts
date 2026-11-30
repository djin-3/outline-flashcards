// Every user-facing string, in Japanese (JA) and English (EN). No Obsidian imports.
//
// `Messages` is derived from JA, and EN must have exactly the same keys and
// function signatures, so a string added to one language and not the other
// does not compile. The language is picked once, at plugin load, from
// Obsidian's own language setting (see `languageOf`). Anything that is not
// Japanese gets English.
//
// Japanese and English are edited together. Keep the same keys and
// function signatures in both.
//
// Not translated on purpose: console output and error-log.jsonl (for whoever
// reads a bug report), and review-log.jsonl.

/** The four ways a card's block id can fail to be written. Also what error-log.jsonl records. */
export type WhyKey = "note-missing" | "write-failed" | "ambiguous" | "line-missing";

export type IndexWarning = { kind: "some"; count: number } | { kind: "one"; path: string };

const f3 = (x: number) => x.toFixed(3);

export const JA = {
	// Ribbon, commands, notices
	ribbon: "Outline Flashcards: 全ノートを復習",
	cmdReviewAll: "全ノートを復習",
	cmdReviewNote: "このノートのカードを復習",
	cmdResume: "復習を再開",
	cmdStop: "復習をやめる",
	cmdClean: "使われていない記録を掃除",
	noCardsToday: "今日復習するカードはありません",
	noteNotFound: (path: string) => `Outline Flashcards: ${path} が見つかりません`,
	noCardsLeft: "Outline Flashcards: 残りのカードはありません",
	backToReview: "復習に戻る",
	stopReview: "復習をやめる",
	why: {
		"note-missing": "ノートが見つからない",
		"write-failed": "ノートに書き込めなかった",
		ambiguous: "同じ問題文の行が複数あって特定できなかった",
		"line-missing": "カードの行が見つからなかった",
	} satisfies Record<WhyKey, string>,
	ratingNotSaved: (why: string, path: string, question: string) => `Outline Flashcards: ${why}ので評価を保存しませんでした（${path}「${question}」）`,
	openWithoutId: (why: string) => `Outline Flashcards: ${why}ので ID を付けずに開きます。問題文を直すと、今回の復習ではこのカードを追えなくなります`,
	logWriteFailed: "Outline Flashcards: 復習ログを書けませんでした（評価は保存済み）",
	logUndoFailed: "Outline Flashcards: 復習ログの取り消しに失敗しました（記録は戻しています）",
	saveFailed: "Outline Flashcards: 復習記録を保存できませんでした",
	indexWarning: (w: IndexWarning) => (w.kind === "some" ? `Outline Flashcards: ${w.count} 件のノートを読めませんでした` : `Outline Flashcards: ${w.path} を読めませんでした`),
	noUnusedRecords: "使われていない記録はありません",
	confirmClean: (n: number) => `どのノートにも対応するカードがない記録が ${n} 件あります。消しますか？（元に戻せません）`,
	cleaned: (n: number) => `${n} 件の記録を消しました`,
	badgeLabel: (due: number, fresh: number) => `Outline Flashcards: 全ノートを復習（期限 ${due} / 新規 ${fresh}）`,
	cancel: "やめる",
	delete: "消す",

	// Review screen
	again: "分からない",
	hard: "難しい",
	good: "普通",
	easy: "簡単",
	reviewDone: (n: number) => `おつかれさま。${n} 回復習しました。`,
	cardGone: "このカードはノートからなくなりました。",
	next: "次へ",
	showAnswer: "答えを見る",
	undoLabel: "一つ前の問題に戻る",
	editLabel: "ノートで編集",
	allNotesTitle: "全ノート",
	tagSeparator: "、",
	minutes: (n: number) => `${n}分`,
	hours: (n: number) => `${n}時間`,
	days: (n: number) => `${n}日`,
	months: (n: number) => `${n}か月`,
	years: (n: number) => `${n}年`,

	// Tag picker
	deckTitle: "復習するタグ",
	deckOpenAll: "すべて開く",
	deckCloseAll: "すべて閉じる",
	deckAllHint: "今日復習するカードすべて",
	deckClose: "閉じる",
	deckOpen: "開く",
	deckCountLabel: (due: number, total: number) => `復習待ち ${due} / 全体 ${total}`,
	deckAllName: "すべて",

	// Settings
	markerName: "カード記号",
	markerDesc: (d: string) => `問題と答えを区切る記号。空白は使えない。既定 ${d}。`,
	newPerDayName: "1日の新規カード上限",
	newPerDayDesc: (d: number) => `1日に初めて出すカードの枚数。既定 ${d}。`,
	randomName: "ランダムに出す",
	randomDesc: "オンにすると、今日出すカードの順番だけを混ぜる。復習の間隔は変わらない。",
	gradeNamesHeading: "評価ボタンの名前",
	gradeNamesDesc: "空欄のときは、その言語の既定の名前を使う。名前だけが変わり、評価の意味（FSRS の Again / Hard / Good / Easy）は変わらない。",
	gradeAgainName: "Again（1）",
	gradeHardName: "Hard（2）",
	gradeGoodName: "Good（3）",
	gradeEasyName: "Easy（4）",
	tagsName: "対象タグ",
	tagsDesc: "カンマ区切り。# はあってもなくてもよい。#flashcards は #flashcards/english にも一致。空なら全ノート。設定すると、全ノートを復習の選択画面にはこのタグとその下のタグだけが並び、「すべて」もこのタグのノートだけになる。「このノートのカードを復習」には効かない。",
	tagsPlaceholder: "flashcards, 英単語",
	foldersName: "除外フォルダ",
	foldersDesc: "1行に1つ。そのフォルダ配下はすべて除外。「このノートのカードを復習」には効かない。",
	excludedTagsName: "除外タグ",
	excludedTagsDesc: "カンマ区切り。# はあってもなくてもよい。#private は #private/diary にも一致する。#privatefoo のような名前の違うタグは除外しない。このタグが付いたノートは丸ごと出題から外れる。「このノートのカードを復習」には効かない。",
	excludedTagsPlaceholder: "private, 下書き",
	advancedHeading: "詳しい設定",
	separatorName: "複数行カードの区切り",
	separatorDesc: (d: string) => `この文字だけの行より上が問題、下が答え。行末の ^ID は付いていてよい。既定 ${d}。`,
	stopName: "複数行カードの終わり",
	stopDesc: (d: string) => `この文字だけの行で答えが終わり、次の問題がその下から始まる。既定 ${d}。`,
	excludeName: "除外記号",
	excludeDesc: (d: string) => `答えの子項目の先頭につけると、その行とその下は答えに入らない。その行自体がカードなら、親の答えから外れるだけでカードとしては残る。空にすると無効。既定 ${d}。`,
	fsrsParamsName: "FSRS：今使っているパラメータ",
	fsrsAutoName: "FSRS：自動で最適化",
	fsrsAutoDesc: "復習が 100 件たまったあと、復習を終えてしばらくすると、自分用のパラメータを自動で確認する。その後は、記録が倍になるか 1 か月たつたびに確認する。新しいパラメータが、まだ学習に使っていない最近の復習を、既定のパラメータと今のパラメータのどちらよりもよく言い当てたときだけ採用する。すでに付いたカードの期限は変えず、次の評価から使う。外部には送らない。",
	fsrsLastName: "FSRS：最後の確認",
	fsrsResetName: "FSRS：既定のパラメータに戻す",
	fsrsResetDesc: "最適化したパラメータをやめて、既定のパラメータに戻す。「前のパラメータに戻す」で元に戻せる。戻したあと、記録が倍になるか 1 か月たつまで、自動の確認は待つ。",
	fsrsResetButton: "既定に戻す",
	fsrsPreviousName: "FSRS：前のパラメータに戻す",
	fsrsPreviousDesc: (previous: string) => `ひとつ前のパラメータ（${previous}）と入れ替える。もう一度押すと元に戻る。`,
	fsrsSwapButton: "入れ替える",

	// FSRS status lines
	paramsDefault: "既定のパラメータを使っています。",
	paramsOptimized: (model: string, date: string, items: number) => `最適化したパラメータ（${model}）を使っています。${date} に、学習に使った復習 ${items} 件から計算しました。`,
	/** The same without "is in use", for the previous weights in the swap row. */
	paramsOptimizedBare: (model: string, date: string, items: number) => `最適化したパラメータ（${model}）。${date} に、学習に使った復習 ${items} 件から計算しました。`,
	autoOff: "自動の最適化はオフです。",
	autoNotYet: "まだ確認していません。復習が 100 件たまったあと、復習を終えてしばらくすると自動で確認します。",
	autoLast: (date: string, detail: string) => `最後の確認は ${date}。${detail}`,
	optimizedNotice: (before: number, after: number) => `Outline Flashcards: パラメータを最適化しました（予測のはずれ ${f3(before)} → ${f3(after)}）`,
	keptAfterRetrain: "見送りました。全体で学習し直すと既定のパラメータと同じになったためです。",
	failedDetail: (stage: string, reason: string) => `失敗しました（${stage}）。次の確認まで待ちます。理由: ${reason}`,
	heldAfterReset: "既定に戻したため、復習の記録が倍になるか 1 か月たつまで、自動の確認は待ちます。",
	heldAfterSwap: "パラメータを入れ替えたため、復習の記録が倍になるか 1 か月たつまで、自動の確認は待ちます。",
	resetNotice: "Outline Flashcards: 既定のパラメータに戻しました。「前のパラメータに戻す」で元に戻せます",
	swapNotice: "Outline Flashcards: 前のパラメータに入れ替えました",
	judgeCurrent: "今のパラメータ",
	judgeDefaults: "既定のパラメータ",
	judgeNumbers: (items: number, against: string, baseline: number, candidate: number) => `未学習の ${items} 件で、予測のはずれ（log loss、小さいほど良い）は ${against} ${f3(baseline)}、新しいパラメータ ${f3(candidate)}`,
	judgeBetter: (numbers: string, wins: number, folds: number) => `採用しました。${numbers}（${wins}/${folds} 回で改善）。`,
	judgeNoGain: (numbers: string) => `見送りました。${numbers}で、差が小さいためです。`,
	judgeUnstable: (numbers: string, wins: number, folds: number) => `見送りました。${numbers}ですが、改善したのは ${wins}/${folds} 回だけでした。`,
	judgeFewTest: "見送りました。比べられる復習がまだ少ないためです。",
	tooFewDetail: (items: number) => `見送りました。学習に使える復習が ${items} 件で、まだ少ないため既定のパラメータのままです。`,
	notWasm: (bytes: number, head: string) => `埋め込みの wasm が wasm ファイルではありません（${bytes} バイト、先頭 ${head || "なし"}）。main.js が壊れているか、途中までしか届いていない可能性があります`,
};

export type Messages = typeof JA;

export const EN: Messages = {
	ribbon: "Outline Flashcards: Review all notes",
	cmdReviewAll: "Review all notes",
	cmdReviewNote: "Review cards in this note",
	cmdResume: "Resume review",
	cmdStop: "Stop review",
	cmdClean: "Clean up unused records",
	noCardsToday: "No cards to review today",
	noteNotFound: (path) => `Outline Flashcards: Could not find ${path}`,
	noCardsLeft: "Outline Flashcards: No cards left",
	backToReview: "Back to review",
	stopReview: "Stop review",
	why: {
		"note-missing": "the note was not found",
		"write-failed": "the plugin could not write to the note",
		ambiguous: "more than one line has the same question, so the card could not be identified",
		"line-missing": "the card's line was not found",
	},
	ratingNotSaved: (why, path, question) => `Outline Flashcards: The rating was not saved because ${why} (${path}, "${question}")`,
	openWithoutId: (why) => `Outline Flashcards: Opening the note without adding an ID because ${why}. If you edit the question, this review can no longer track the card.`,
	logWriteFailed: "Outline Flashcards: Could not write the review log (the rating is saved)",
	logUndoFailed: "Outline Flashcards: Could not undo the review log entry (the card's record was restored)",
	saveFailed: "Outline Flashcards: Could not save the review records",
	indexWarning: (w) => (w.kind === "some" ? `Outline Flashcards: Could not read ${w.count} ${w.count === 1 ? "note" : "notes"}` : `Outline Flashcards: Could not read ${w.path}`),
	noUnusedRecords: "There are no unused records",
	confirmClean: (n) => `${n} ${n === 1 ? "record has" : "records have"} no matching card in any note. Delete ${n === 1 ? "it" : "them"}? This cannot be undone.`,
	cleaned: (n) => `Deleted ${n} ${n === 1 ? "record" : "records"}`,
	badgeLabel: (due, fresh) => `Outline Flashcards: Review all notes (due ${due} / new ${fresh})`,
	cancel: "Cancel",
	delete: "Delete",

	again: "Again",
	hard: "Hard",
	good: "Good",
	easy: "Easy",
	reviewDone: (n) => `All done. You reviewed ${n} ${n === 1 ? "card" : "cards"}.`,
	cardGone: "This card is no longer in the note.",
	next: "Next",
	showAnswer: "Show answer",
	undoLabel: "Undo the last rating",
	editLabel: "Edit in the note",
	allNotesTitle: "All notes",
	tagSeparator: ", ",
	minutes: (n) => `${n}m`,
	hours: (n) => `${n}h`,
	days: (n) => `${n}d`,
	months: (n) => `${n}mo`,
	years: (n) => `${n}y`,

	deckTitle: "Tags to review",
	deckOpenAll: "Expand all",
	deckCloseAll: "Collapse all",
	deckAllHint: "All cards to review today",
	deckClose: "Collapse",
	deckOpen: "Expand",
	deckCountLabel: (due, total) => `Due ${due} / total ${total}`,
	deckAllName: "All",

	markerName: "Card marker",
	markerDesc: (d) => `The marker that separates the question from the answer. Cannot contain spaces. Default: ${d}.`,
	newPerDayName: "New cards per day",
	newPerDayDesc: (d) => `The number of new cards introduced each day. Default: ${d}.`,
	randomName: "Random order",
	randomDesc: "If enabled, only the order of today's cards is shuffled. Review intervals do not change.",
	gradeNamesHeading: "Rating button names",
	gradeNamesDesc: "Leave a field empty to use the default name for the current language. Only the labels change. The ratings themselves (FSRS Again, Hard, Good, and Easy) do not.",
	gradeAgainName: "Again (1)",
	gradeHardName: "Hard (2)",
	gradeGoodName: "Good (3)",
	gradeEasyName: "Easy (4)",
	tagsName: "Target tags",
	tagsDesc: 'Comma-separated. The # is optional. #flashcards also matches #flashcards/english. Empty means all notes. When set, the "Review all notes" picker lists only these tags and the tags under them, and "All" covers only notes with these tags. It has no effect on "Review cards in this note".',
	tagsPlaceholder: "flashcards, vocabulary",
	foldersName: "Excluded folders",
	foldersDesc: 'One folder path per line. Everything under each listed folder is excluded. It has no effect on "Review cards in this note".',
	excludedTagsName: "Excluded tags",
	excludedTagsDesc: 'Comma-separated. The # is optional. #private also matches #private/diary, but not a different tag such as #privatefoo. Notes with these tags are left out of review entirely. It has no effect on "Review cards in this note".',
	excludedTagsPlaceholder: "private, draft",
	advancedHeading: "Advanced settings",
	separatorName: "Separator line for multi-line cards",
	separatorDesc: (d) => `A line containing only this text separates the question (above) from the answer (below). A trailing ^ID is allowed. Default: ${d}.`,
	stopName: "Stop line for multi-line cards",
	stopDesc: (d) => `A line containing only this text ends the answer. The next question starts below it. Default: ${d}.`,
	excludeName: "Answer exclusion marker",
	excludeDesc: (d) => `Put this at the start of a child item to leave that item, and everything under it, out of the parent's answer. If that item is itself a card, it stays a card. Leave empty to turn this off. Default: ${d}.`,
	fsrsParamsName: "FSRS: current weights",
	fsrsAutoName: "FSRS: automatic optimization",
	fsrsAutoDesc: "Once 100 reviews have accumulated, and a while after you finish a review, the plugin checks whether weights fitted to your own reviews would predict them better. After that it checks again each time the review log has twice as many entries, or a month has passed. New weights are adopted only if they predict recent reviews they were not trained on better than both the default weights and the current weights. Due dates already set do not change. The new weights apply from the next rating. Nothing is sent anywhere.",
	fsrsLastName: "FSRS: last check",
	fsrsResetName: "FSRS: reset to the default weights",
	fsrsResetDesc: 'Stop using the optimized weights and go back to the defaults. "FSRS: restore the previous weights" undoes this. After a reset, the automatic check waits until the review log has twice as many entries, or a month has passed.',
	fsrsResetButton: "Reset",
	fsrsPreviousName: "FSRS: restore the previous weights",
	fsrsPreviousDesc: (previous) => `Swap with the previous weights (${previous}). Press again to swap back.`,
	fsrsSwapButton: "Swap",

	paramsDefault: "Using the default weights.",
	paramsOptimized: (model, date, items) => `Using optimized weights (${model}), computed on ${date} from ${items} reviews used for training.`,
	paramsOptimizedBare: (model, date, items) => `Optimized weights (${model}), computed on ${date} from ${items} reviews used for training.`,
	autoOff: "Automatic optimization is off.",
	autoNotYet: "Not checked yet. Once 100 reviews have accumulated, it checks automatically a while after you finish a review.",
	autoLast: (date, detail) => `Last check: ${date}. ${detail}`,
	optimizedNotice: (before, after) => `Outline Flashcards: Optimized the weights (prediction error ${f3(before)} → ${f3(after)})`,
	keptAfterRetrain: "Skipped. Training again on all reviews gave the same weights as the defaults.",
	failedDetail: (stage, reason) => `Failed (${stage}). Waiting for the next check. Reason: ${reason}`,
	heldAfterReset: "You reset the weights, so the automatic check waits until the review log has twice as many entries, or a month has passed.",
	heldAfterSwap: "You swapped the weights, so the automatic check waits until the review log has twice as many entries, or a month has passed.",
	resetNotice: 'Outline Flashcards: Reset to the default weights. "FSRS: restore the previous weights" undoes this.',
	swapNotice: "Outline Flashcards: Switched to the previous weights",
	judgeCurrent: "the current weights",
	judgeDefaults: "the default weights",
	judgeNumbers: (items, against, baseline, candidate) => `On ${items} reviews not used for training, the prediction error (log loss, lower is better) was ${f3(baseline)} for ${against} and ${f3(candidate)} for the new weights`,
	judgeBetter: (numbers, wins, folds) => `Adopted. ${numbers} (better in ${wins} of ${folds} rounds).`,
	judgeNoGain: (numbers) => `Skipped. ${numbers}. The difference is too small.`,
	judgeUnstable: (numbers, wins, folds) => `Skipped. ${numbers}, but they were better in only ${wins} of ${folds} rounds.`,
	judgeFewTest: "Skipped. There are not enough reviews to compare yet.",
	tooFewDetail: (items) => `Skipped. Only ${items} reviews are usable for training, so the default weights stay.`,
	notWasm: (bytes, head) => `The embedded wasm is not a wasm file (${bytes} bytes, starts with ${head || "nothing"}). main.js may be damaged or incomplete.`,
};

export type Language = "ja" | "en";

/** Obsidian reports a language code such as "ja", "en", "zh-TW". Japanese gets Japanese; everything else English. */
export function languageOf(code: string | null | undefined): Language {
	return typeof code === "string" && /^ja(\b|[-_])/i.test(code.trim()) ? "ja" : "en";
}

export function messagesFor(language: Language): Messages {
	return language === "ja" ? JA : EN;
}
