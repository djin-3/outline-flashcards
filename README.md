# Outline Flashcards

Turn nested bullet lists into spaced-repetition flashcards.

Author: Djin-3

ノートの箇条書きをカードにして、間隔反復（FSRS）で復習する。既定の記号は `;;`（設定で変更できる）。記号の右が空なら、子項目が答えになる。

```
- 首都はどこ？ ;;
    - 東京
```

外部サービスへの通信はしない。広告や利用状況の送信もない。復習記録はプラグインの `data.json` に保存する。`isDesktopOnly` は false。Node.js や Electron の API を使わないので、デスクトップとモバイルの両方で動く。

## 使い方

リボン、またはコマンド「全ノートを復習」でタグを選んで復習を始める。「このノートのカードを復習」は、開いているノートだけを対象にする。答えを出してから、もう一度 / 難しい / 普通 / 簡単で評価する。押し間違えたときは、戻る操作で直前の評価を取り消せる。

設定で、カード記号、1日の新規カード上限、ランダムに出す、対象タグ、除外フォルダを変えられる。ランダムに出すをオンにすると、今日出すカードの順番だけが混ざる。`%%` コメントはカードにしない。

## FSRS の係数の最適化

設定の「FSRS の係数」にある「最適化」を押すと、これまでの復習ログ（`review-log.jsonl`）から、自分の記憶に合う係数（FSRS-6 の 21 個）を計算する。自動では動かない。ボタンを押したときだけ、同梱の `fsrs-binding.wasm32-wasip1.wasm` を読み込んで計算し、終わったら解放する。

- 使った記録の件数と、今の係数・新しい係数の一覧が出る。「保存」を押すまで何も変わらない。
- 保存した係数は、次の評価から使う。すでに付いたカードの期限は動かない。
- 記録が 400 件未満だと警告が出る。70 件前後より少ないと、既定の係数のままになり、保存できない。
- 「既定に戻す」で既定の係数に戻せる。「前の係数に戻す」で、直前の状態に入れ替えられる（もう一度押すと元に戻る）。
- 計算はすべて端末の中で行い、外部には何も送らない。
- 失敗したときは通知が出て、プラグインのフォルダの `error-log.jsonl` と開発者コンソールに理由が残る。

## インストール

1. このプラグインの `main.js`、`manifest.json`、`styles.css`、`fsrs-binding.wasm32-wasip1.wasm` の 4 つを、保管庫の `.obsidian/plugins/outline-flashcards/` に置く（上書きでよい）。係数の最適化を使わないなら wasm は読み込まれないが、ファイルは置いておく。
2. Obsidian を再読み込みし、コミュニティプラグインから Outline Flashcards を有効にする。

## ライセンス

プラグイン本体は BSD Zero Clause License (0BSD)。公式サンプルプラグインの文面を受け継ぎ、Copyright は Dynalist Inc. と Djin-3。

配布する `main.js` には [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.4.2 を同梱する。ts-fsrs は MIT License、Copyright (c) 2026 Open Spaced Repetition。全文は `LICENSE` と `main.js` 先頭のバナーにある。

最適化には `@open-spaced-repetition/binding-wasm32-wasip1` 0.6.3（MIT）の wasm を別ファイルで同梱する。これに実行環境の `@napi-rs/wasm-runtime`、`@emnapi/core`、`@emnapi/runtime`（いずれも MIT）が付き、wasm の中には fsrs-rs（BSD-3-Clause、Copyright (c) 2023 Open Spaced Repetition）が入っている。著作権表示と許諾文は `THIRD-PARTY-NOTICES.txt` と `main.js` 先頭のバナーにある。
