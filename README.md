# Outline Flashcards

English | [日本語](README.ja.md)

An Obsidian plugin that turns nested bullet lists into spaced-repetition flashcards, scheduled with FSRS. By Djin-3.

Write a question, a marker (`;;` by default), and the answer. You can change the marker in settings. If nothing follows the marker, the child items become the answer.

```
- What is the capital of Japan? ;; Tokyo
- Primary colors of light ;;
    - Red
    - Green
    - Blue
```

The plugin makes no network requests, sends no usage data, and shows no ads. Everything it stores stays in your vault. It works on desktop and mobile (`isDesktopOnly` is false) because it does not use Node.js or Electron APIs. The interface uses Japanese when Obsidian is set to Japanese, and English otherwise.

## Usage

1. Add `;;` to a list item, as above.
2. Run the command **Review all notes** (or use the ribbon icon), pick a tag or **All**, and start. **Review cards in this note** reviews only the open note.
3. Show the answer, then rate it: **Again**, **Hard**, **Good**, or **Easy**. Each button shows when the card will come back. If you press the wrong button, use the back button to undo the last rating.
4. Use the ⋮ menu in the review window to edit the card's lines in the note without leaving the review.

The plugin does not treat the following as cards:

- a marker inside a word (`foo;;bar`)
- a longer run of the same character as the marker (`;;;` when the marker is `;;`)
- a marker inside inline code or a code block
- a card with no answer and no children
- anything inside a `%%comment%%`

### Card ID

On the first rating, the plugin appends an Obsidian block ID (` ^abc123`) to the card's line. With an ID, the card keeps its review history when you reword the question. You can also add IDs yourself.

### Multi-line cards

For a question or an answer that does not fit on one line, put a separator line (`;;;` by default) between them, and end the answer with a stop line (`__` by default):

```
Name all three primary colors of light.
;;;
- Red
- Green
- Blue
__
```

The text above the separator line is the question. The text below it, up to the stop line, is the answer. Both can be several lines, and can include lists and quotes. An outline card inside a multi-line card stays its own card. You can change both lines under **Advanced settings**.

### Leaving a line out of an answer

Put the answer exclusion marker (`:` by default) at the start of a child item to leave that item, and everything below it, out of the parent's answer. If that item is itself a card, it stays a card.

## Settings

- **Card marker**, **New cards per day** (default 20), and **Random order** (shuffles only the order of today's cards).
- **Rating button names**: the labels on the four rating buttons (Again, Hard, Good, and Easy). Leave a field empty to use the default name for the current language. In Japanese the defaults are 分からない, 難しい, 普通, and 簡単. Only the labels change. The ratings themselves do not.
- **Target tags**: limit **Review all notes** to these tags and the tags under them. Leave this empty for all notes.
- **Excluded folders**: notes in these folders are left out of **Review all notes**. This setting does not affect **Review cards in this note**.
- **Excluded tags**: notes with these tags, or with tags nested under them, are left out of **Review all notes**. For example, `private` also matches `private/diary`, but not `privatefoo`. Review records are kept. This setting does not affect **Review cards in this note**.
- **Advanced settings**: the separator line and stop line for multi-line cards, the answer exclusion marker, and the FSRS weights (see below). Also **Don't show child items when the answer is on the same line** (off by default). When this is off, a card such as `Q;;A` also lists the next level of bullet items under A, one level only, and a child card shows only its question. When this is on, only A is shown.

## FSRS and automatic optimization

Scheduling uses [FSRS-6](https://github.com/open-spaced-repetition/ts-fsrs). With no setup, the plugin also tries to fit the 21 FSRS weights to your own reviews, using your review log (`review-log.jsonl`). You can turn this off under **Advanced settings**, in **FSRS: automatic optimization** (on by default).

- It runs once at least 100 reviews have accumulated, a little after you close a review, or about a minute and a half after Obsidian opens. It never runs during a review. After that it checks again each time the review log has twice as many entries, or a month has passed.
- New weights are evaluated on recent reviews that were not used for training. The check uses three time-ordered ranges. Each range is tested with weights trained only on the reviews before it.
- The new weights are adopted only if they predict better than both the default weights and the current weights, in every range, and at least 1.5% better overall. When that happens you get a one-line notice. Otherwise nothing is shown.
- While there are too few usable reviews (about 600), the default weights stay.
- New weights apply from the next rating. Due dates already set do not change.
- **FSRS: last check** shows when it ran, what happened, and the numbers compared. **FSRS: reset to the default weights** and **FSRS: restore the previous weights** let you go back at any time. After you reset or restore, the automatic check waits until the review log has twice as many entries, or a month has passed.
- All computation happens on your device. The optimizer is a WebAssembly module (about 1.4 MB) inside `main.js`. It is loaded only for a check, then discarded.
- A failure shows no notice. The reason is written to `error-log.jsonl` and the developer console, and nothing is retried until the next condition is met.

## Where your data is stored

- Review records (due dates, FSRS state, weights): `data.json` in the plugin folder, `.obsidian/plugins/outline-flashcards/`.
- Review history: `review-log.jsonl` in the same folder. Failures: `error-log.jsonl`.
- In your notes, the only change is the ` ^id` appended to a card's line on its first rating (and edits you save from the review window).
- Nothing leaves your device.

### Log size limits

- `review-log.jsonl` removes cards whose last rating is more than 2 years old, one card at a time. A card's history is kept or removed as a whole, because a partial history cannot be used for training. Cards you still review keep their old history. Above 100,000 lines, cards that cannot be used for training are removed first, then the ones reviewed longest ago.
- `error-log.jsonl` keeps its last 300 lines once it passes 600.
- Both run at most once a week, a little after Obsidian opens or after a review. A rewrite writes a new file, reads it back, then swaps it in. If it stops halfway, the next start restores the original.

## Install

The plugin is not in the community plugin list yet. Copy these three files from the release into `<your vault>/.obsidian/plugins/outline-flashcards/` (overwrite them if they are already there). Then reload Obsidian and enable **Outline Flashcards** under Community plugins:

- `main.js` (about 2.2 MB: it contains the optimizer and the license notices)
- `manifest.json`
- `styles.css`

No other file is needed. Tools that fetch exactly these three files, such as BRAT, work too.

A sample vault is in `sample-vault/`.

## License

The plugin is under the BSD Zero Clause License (0BSD). The text follows the `LICENSE` of Obsidian's official sample plugin, so the copyright lines are Dynalist Inc. (as in the sample plugin) and Djin-3. 0BSD does not require keeping those lines. They are kept to record where the text comes from.

`main.js` bundles [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.4.2 (MIT, Copyright (c) 2026 Open Spaced Repetition) and a WebAssembly build of the FSRS optimizer: `@open-spaced-repetition/binding-wasm32-wasip1` 0.6.3 (MIT), with its runtime `@napi-rs/wasm-runtime`, `@emnapi/core`, and `@emnapi/runtime` (MIT). Inside the wasm are fsrs-rs (BSD-3-Clause, Copyright (c) 2023 Open Spaced Repetition) and Rust crates under MIT, Apache-2.0, ISC, BSL-1.0, Unicode-3.0, and public-domain terms. None of them is under a copyleft license. The copyright notices and license texts are in [`THIRD-PARTY-NOTICES.txt`](THIRD-PARTY-NOTICES.txt) and at the top of `main.js`, so `main.js` alone carries them.
