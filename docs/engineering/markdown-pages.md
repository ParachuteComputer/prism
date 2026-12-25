# Pages as Markdown

Where a host stores pages as Markdown (`VaultClient.pageFormat: "markdown"`; today the direct client,
`apps/web/src/direct`), this is what is stored and why. Code: `packages/core/src/lib/markdown/`
(`portable.ts` reads, `pageMarkdown.ts` writes and guards, `markdownSchema.ts` adds what the editor needs).
Tests: `apps/web/e2e-direct/format.spec.ts`, one case per row below.

## The rule

1. Standard Markdown first (CommonMark, then GitHub's).
2. Else the form most other programs read: Obsidian's, then Pandoc's.
3. Else one line of plain HTML, which every Markdown program passes through.

## What each block is stored as

| Block | Stored as | Read by |
|---|---|---|
| Heading, list, quote, divider, link, bold, italic | CommonMark | all |
| To-do | `- [ ] Dig` / `- [x] Dig` | GitHub, Obsidian |
| Table | GFM table; a line break in a cell is `<br>` | GitHub, Obsidian, Pandoc |
| Table with merged, sized or coloured cells | one line of `<table>` | as HTML |
| Code block | fenced, with its language | all |
| Strike | `~~x~~` | GitHub, Obsidian |
| Highlight | `==x==` | Obsidian, Pandoc (`mark`) |
| Coloured highlight | `<mark data-color="…">` | as HTML |
| Underline | `<u>x</u>` (Markdown has none) | as HTML |
| Text colour | `<span style="color:red">x</span>` | as HTML |
| Callout | `> [!TIP]` and quoted lines; the first bold line is its title: `> [!TIP] Title` | GitHub (five kinds), Obsidian (all) |
| Callout, own emoji | `> [!NOTE] 🌱` | as a note |
| Callout, coloured | `> [!TIP\|blue_background]` (Obsidian's metadata) | Obsidian |
| Toggle | `<details>`, `<summary>`, Markdown inside with empty lines around it | GitHub, Obsidian |
| Toggle heading | the same with `<summary><h2>…</h2></summary>` | GitHub, Obsidian |
| Columns | `<div class="columns">` holding `<div class="column">`, Markdown inside | Pandoc; elsewhere one below the other |
| Image | `![alt](src)`; with a width `![alt\|300](src)` | all; the width: Obsidian |
| Image with a caption | `<figure><img …><figcaption>…</figcaption></figure>` | as HTML |
| Video and other embeds | `![](https://youtu.be/…)` | Obsidian; elsewhere a picture link |
| Embed with a height, file, web bookmark | one line of `<div data-type="…">` with a normal link inside | as a link |
| Table of contents | `[TOC]` | Typora, Python-Markdown and others |
| Page link | `[[Page]]`, `[[Page\|words]]` | Parachute, Obsidian |
| Sub-page, database, person or date chip | one HTML element that names the record's id | Prism only |
| Footnote | stays the text `[^1]` and `[^1]: …` | GitHub, Obsidian, Pandoc |
| Line break | `\` at the line's end; a plain line end is shown as a break too, as Parachute's app and Obsidian do, and stays plain | all |

Kind and emoji of a callout: NOTE 📝, TIP 💡, IMPORTANT ❗, WARNING ⚠️, CAUTION 🛑, abstract 📋, info ℹ️, todo ☑️,
success ✅, question ❓, failure ❌, danger ⚡, bug 🐛, example 🧪, quote 💬. A kind Prism does not know shows 📌 and keeps its name.

## What a save does to the text

- A block nobody touched keeps its exact text, whoever wrote it. In a block that changed, the change is carried into the
  text as it stood, word by word, so `* bullets`, `_italic_` and tight tables stay (`writePage`).
- Every block is read back before it is accepted. One that would come back different is written with more escaping, then with
  tags, then as one line of HTML. So a save can restyle a block, but not drop anything.
- Front matter is always first: put something above it and it goes back to the top. A second one, pasted from another page, is
  kept as a line of HTML.
- Windows line ends stay Windows line ends. A file that mixes both gets plain ones at its first edit.

## What the editor has no block for

It stands in a **locked box** that shows its source: it can be moved or deleted, not edited, and is stored byte for byte. The
rest of the page is edited as usual. Locked: front matter, HTML comments, formulas, `<kbd>` `<sup>` and other tags, frames,
somebody else's HTML, a picture inside a link, code whose spaces matter in a sentence, a code block with more than a language
in its first line, a footnote of several paragraphs.

**Read-only** is left for one case: marks of Prism's live editor inside the text (`data-comment-id`, tracked changes). Editing
around them could cut a comment loose. The page says so.

## Comments and suggested edits are records

Not in the text: a mark there is noise to every other program, and a comment would be an edit of the page. Each is a record:

```
tag     prism-comment
link    comment-on → the page
body    what was said (may be empty for a suggestion)
fields  page         the page's id
        status       open | resolved | accepted | declined
        anchor       {type: "TextQuoteSelector", exact, prefix, suffix}   none = the page as a whole
        reply_to     the thread's first comment
        replacement  a suggested edit: what the words become ("" = take them out)
```

The place is found by the quoted words and the 32 characters around them (the W3C selector; the code is Parachute's own,
`lib/comments/anchors.ts`), so it survives edits and other programs. If the words are gone, the comment stays in the list
without a place. **Accept** marks the record
first and then changes only the words that differ. It refuses when the quoted words are gone or stand somewhere else (fewer
than 8 characters around them match), and when the change is more than words: a chip, a locked part, a second paragraph. The records are left out of the
tree, lists, search and tags, and go when the page is deleted for good. Who wrote one is the vault's own stamp, not a field.

## Limits

- Prism's server and live editor still store HTML. Don't edit one vault through both: an edit there turns the page into HTML.
- A suggestion covers words inside one paragraph.
- The vault gives people as ids, not names, so another person's comment says "Somebody else".
- A page of 500,000 characters takes a few seconds to open and to save.
