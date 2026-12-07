# Outline Flashcards

English | [日本語](README.ja.md)

Turn nested bullet lists in Obsidian into spaced-repetition flashcards scheduled with FSRS.

Write a question, a marker (`;;` by default, configurable in settings), and the answer. Even when you write an answer on the same line, the first level of nested items underneath is shown below it by default (you can turn this off in settings). If you leave the right side of the marker blank, the nested items underneath become the answer.

```markdown
- What is the capital of Japan? ;; Tokyo
- Primary colors of light ;;
    - Red
    - Green
    - Blue
```

Everything stays in your vault: no network requests, no telemetry, and no ads. Because the plugin does not depend on Node.js or Electron APIs, it runs on both desktop and mobile (`isDesktopOnly: false`). The interface is shown in Japanese when Obsidian is set to Japanese, and in English otherwise.

## Usage

1. Add `;;` to a list item as shown above.
2. Click the ribbon icon or run **Review all notes**, then pick a tag or **All** to start. To review only the open note, run **Review cards in this note**.
3. Reveal the answer and rate how well you remembered it: **Again**, **Hard**, **Good**, or **Easy**. Each button displays the next review interval. If you press the wrong button, use the back button to undo your last rating.
4. Open the `⋮` menu in the review window to edit the card directly in the note without leaving your session.

The following are ignored and not turned into cards:

- A marker inside a word (for example, `foo;;bar`)
- A longer run of the same character (for example, `;;;` when the marker is `;;`)
- Markers inside inline code or code blocks
- Lines with neither an answer nor nested items
- Anything inside an Obsidian comment (`%%comment%%`)

### Card IDs

The first time you rate a card, the plugin appends an Obsidian block ID (such as ` ^abc123`) to its line. This lets the card keep its review history even if you reword the question later. You can also add block IDs manually.

### Multi-line cards

When a question or answer spans multiple lines, place a separator line (`;;;` by default) between them and end the answer with a stop line (`__` by default):

```markdown
Name all three primary colors of light.
;;;
- Red
- Green
- Blue
__
```

Everything above the separator is the question, and everything between the separator and the stop line is the answer. Both can span multiple lines and include lists, blockquotes, and other Markdown. Any regular outline card written inside a multi-line card remains a separate card. You can customize both lines under **Advanced settings**.

### Excluding lines from an answer

Start a nested item with the answer exclusion marker (`:` by default) to leave that item and everything nested under it out of the parent card's answer. If that excluded item is itself a card, it still works as its own card.

## Settings

- **Card marker**: The symbol that separates a question from an answer (default: `;;`).
- **New cards per day**: Maximum number of new cards introduced per day (default: 20).
- **Random order**: Shuffles only the order of today's review queue without changing review intervals.
- **Rating button names**: Custom labels for the four rating buttons (Again, Hard, Good, Easy). Leave a field blank to use the default label for the current language (in Japanese: 分からない, 難しい, 普通, 簡単). Only the button text changes; the underlying ratings stay the same.
- **Target tags**: Limit **Review all notes** to notes with these tags or nested subtags. Leave blank to include all notes.
- **Excluded folders**: Skip notes inside these folders during **Review all notes**. This does not affect **Review cards in this note**.
- **Excluded tags**: Skip notes with these tags or nested subtags during **Review all notes**. For example, `private` matches `private/diary` as well, but not `privatefoo`. Existing review records are kept, and **Review cards in this note** is unaffected.
- **Advanced settings**:
  - **Separator line** and **Stop line** for multi-line cards, and the **Answer exclusion marker**.
  - **Don't show child items when the answer is on the same line** (off by default): When off, a card like `Q;;A` also shows the first level of nested items below `A` (if a nested item is itself a card, only its question is shown). Turn this on to show only `A`.
  - **FSRS weights** and automatic optimization (details below).

## FSRS and automatic optimization

Scheduling uses [FSRS-6](https://github.com/open-spaced-repetition/ts-fsrs). With no extra setup, the plugin also tries to tune the 21 FSRS weights to your own memory using your review history (`review-log.jsonl`). You can turn this off under **Advanced settings** via **FSRS: automatic optimization** (on by default).

- Once you have at least 100 reviews, optimization checks run in the background shortly after you finish a review session or about 90 seconds after Obsidian starts—never during a review. After that, it checks again whenever your review log doubles in size or a month has passed.
- Candidate weights are tested on recent reviews held out from training, using three time-ordered splits where each split is evaluated with weights trained only on earlier reviews.
- New weights are adopted only if they beat both the default weights and your current weights across all three splits and improve overall prediction by at least 1.5%. When updated, you get a one-line notice; otherwise it stays silent.
- Until you have enough usable review history (around 600 reviews), the default weights remain in use.
- Updated weights apply starting from your next rating and do not reschedule already-scheduled cards.
- **FSRS: last check** shows when the last check ran, its outcome, and the compared metrics. You can roll back anytime with **FSRS: reset to the default weights** or **FSRS: restore the previous weights**. After a reset or restore, automatic checks wait until your log doubles again or a month passes.
- All computation runs locally on your device. The optimizer is a WebAssembly module (about 1.4 MB) bundled inside `main.js`; it is loaded only during a check and freed afterward.
- If a check fails, no notice pops up. The error is logged to `error-log.jsonl` and the developer console, and the plugin waits until the next scheduled condition before trying again.

## Where your data is stored

- **Review state** (due dates, FSRS state, weights): `.obsidian/plugins/outline-flashcards/data.json`
- **Logs**: `review-log.jsonl` (review history) and `error-log.jsonl` (errors) in the same plugin folder.
- **Your notes**: Only modified to append a block ID (` ^xxxxxx`) on a card's first rating, or when you explicitly save edits from the review window. Nothing ever leaves your device.

### Log size limits

- `review-log.jsonl` prunes cards whose last review was more than 2 years ago, removing each card's history as a whole (partial histories cannot be used for training). Cards you continue to review keep their full history. If the log exceeds 100,000 lines, cards unusable for training are pruned first, followed by the oldest reviewed cards.
- `error-log.jsonl` trims down to the latest 300 lines once it exceeds 600 lines.
- Log maintenance runs at most once a week, shortly after startup or after a review. Rewrites write to a new file, verify it by reading it back, and swap it in; if interrupted, the next startup restores the original file.

## Installation

This plugin is not yet listed in Obsidian's Community Plugins directory. To install it manually, download `outline-flashcards.zip` from the latest release and unzip it into `<your vault>/.obsidian/plugins/` (overwriting any existing files; your settings and review history are kept), then reload Obsidian and enable **Outline Flashcards** in Community Plugins. The release's "Source code" archives are the repository, not the plugin.

The zip holds an `outline-flashcards/` folder with these three files, which the release also lists one by one:

- `main.js` (about 2.2 MB, including the FSRS optimizer and third-party license notices)
- `manifest.json`
- `styles.css`

No other files are required. Plugin managers that fetch these three files directly from GitHub releases, such as BRAT, also work.

You can explore examples in the `sample-vault/` folder.

## License

This plugin is released under the BSD Zero Clause License (0BSD). Its `LICENSE` file follows Obsidian's official sample plugin, retaining both Dynalist Inc. and Djin-3 in the copyright lines to preserve provenance (though 0BSD does not require keeping them).

`main.js` bundles [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.4.2 (MIT, Copyright (c) 2026 Open Spaced Repetition) and a WebAssembly build of the FSRS optimizer: `@open-spaced-repetition/binding-wasm32-wasip1` 0.6.3 (MIT) along with its runtime `@napi-rs/wasm-runtime`, `@emnapi/core`, and `@emnapi/runtime` (MIT). Inside the WebAssembly binary are fsrs-rs (BSD-3-Clause, Copyright (c) 2023 Open Spaced Repetition) and Rust crates under MIT, Apache-2.0, ISC, BSL-1.0, Unicode-3.0, and public-domain licenses. None of the bundled dependencies use copyleft licenses. Full copyright notices and license texts are included in [`THIRD-PARTY-NOTICES.txt`](THIRD-PARTY-NOTICES.txt) and in the header banner of `main.js`, so `main.js` is self-contained.
