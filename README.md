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

## インストール

1. このプラグインの `main.js`、`manifest.json`、`styles.css` を、保管庫の `.obsidian/plugins/outline-flashcards/` に置く（上書きでよい）。
2. Obsidian を再読み込みし、コミュニティプラグインから Outline Flashcards を有効にする。

## ライセンス

プラグイン本体は BSD Zero Clause License (0BSD)。公式サンプルプラグインの文面を受け継ぎ、Copyright は Dynalist Inc. と Djin-3。

配布する `main.js` には [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.4.2 を同梱する。ts-fsrs は MIT License、Copyright (c) 2026 Open Spaced Repetition。全文は `LICENSE` と `main.js` 先頭のバナーにある。
