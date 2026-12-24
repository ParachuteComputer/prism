const row = (rows: string[]) => rows.join("\n") + "\n";
/**
 * One of every block kind, exactly as Prism writes it: Markdown → editor → Markdown is the same bytes,
 * with nothing to compare against. The syntax table is docs/engineering/markdown-pages.md.
 */
export const written: Record<string, string> = {
  "headings": "# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n",
  "bold, italic, strike, code, link": "Plant **peas** *early* by ~~the wall~~ `a_b` [the fence](https://example.org/a) and [its [old] gate](https://example.org/g \"The gate\").\n",
  "bold and italic together": "***Both*** and **bold with *italic* in it**.\n",
  "bold code, linked code": "**`a_b`** and **run `x` now**, see [`y`](https://example.org/y).\n",
  "bare web address": "See <https://example.org/x_y> for more.\n",
  "underline, highlight": "An <u>underlined</u> and ==marked **bold**== word.\n",
  "text colour": "A <span style=\"color:red\">red **bold**</span> word.\n",
  "coloured highlight": "A <mark data-color=\"#fde68a\" style=\"background-color: rgb(253, 230, 138); color: inherit;\">yellow</mark> word.\n",
  "line break": "One line\\\nand the next.\n",
  "line end inside a paragraph": "One line\nand *the next\nand* one more.\n",
  "bullets, nested": "- Peas\n- Beans\n  - Runner\n  - Broad\n- Kale\n",
  "numbered list from 3": "3. Dig\n4. Sow\n   - Peas\n",
  "to-dos, nested": "- [x] Buy twine\n- [ ] Dig the bed\n  - [ ] Find the spade\n",
  "two lists in a row": "- one\n\n* two\n",
  "quote": "> Sow thin.\n>\n> Water often.\n",
  "code block": "```js\nconst a = 1;\n\nif (a < 2) go(\"<b>\");\n```\n",
  "code block with fences in it": "````md\n```js\na\n```\n````\n",
  "code block without a language, empty last line": "```\na\n\n```\n",
  "table": row(["| Bed | Crop |", "| --- | --- |", "| 1 | **Peas** |", "| 2 | a \\| b<br>c |", "| [[Garden/Bed_two\\|bed two]] |  |"]),
  "divider": "Above\n\n---\n\nBelow\n",
  "callout": "> [!TIP]\n> Water **early**, see [[Garden/Bed_two|bed two]].\n",
  "callout with a title": "> [!WARNING] Mind the *late* frost\n> Cover the beans.\n>\n> - fleece\n> - pegs\n",
  "callout with its own emoji": "> [!NOTE] 🌱\n> Seeds.\n",
  "callout with its own emoji and a title": "> [!NOTE] 👩‍🌾 Who waters\n> Ana.\n",
  "callout, coloured": "> [!TIP|blue_background]\n> Water.\n",
  "callout in a callout, with a toggle": "> [!NOTE]\n> One.\n>\n> > [!bug]\n> > Two.\n>\n> <details>\n> <summary>More</summary>\n>\n> Three.\n>\n> </details>\n",
  "toggle": "<details>\n<summary>More <strong>words</strong> &amp; [[Peas]]</summary>\n\nHidden **words**.\n\n- one\n\n```js\na\n\nb\n```\n\n</details>\n\nAfter\n",
  "toggle heading": "<details>\n<summary><h2>Beds</h2></summary>\n\nTwo.\n\n</details>\n",
  "empty toggle": "<details>\n<summary></summary>\n\n</details>\n",
  "columns": "Before\n\n<div class=\"columns\">\n\n<div class=\"column\">\n\n## Left\n\n- [ ] Dig\n\n</div>\n\n<div class=\"column\" style=\"flex-grow: 1.5\">\n\n> [!TIP]\n> Right\n\n</div>\n\n</div>\n",
  "wiki links": "See [[Garden/Plan]], [[Garden/Bed_two|bed two]], ![[Peas.png]] and [[Peas#Sowing]].\n",
  "image": "![The bed](https://example.org/bed.png)\n",
  "image, sized": "![The bed|300](https://example.org/bed.png)\n",
  "image with a caption": "<figure><img src=\"/api/storage/2026-01-01/bed.png\" alt=\"The bed\" width=\"300\" data-align=\"center\"><figcaption>In &lt;May&gt;</figcaption></figure>\n",
  "video": "![](https://www.youtube.com/watch?v=abcdefghijk)\n",
  "embed, sized": "Before\n\n<div data-url=\"https://vimeo.com/12345678\" data-height=\"400\" data-type=\"embed\"><a href=\"https://vimeo.com/12345678\" rel=\"noopener noreferrer\">https://vimeo.com/12345678</a></div>\n",
  "file": "Before\n\n<div data-src=\"/api/storage/2026-01-01/plan.pdf\" data-name=\"plan.pdf\" data-size=\"1200\" data-mime=\"application/pdf\" data-kind=\"pdf\" data-type=\"attachment\"><a href=\"/api/storage/2026-01-01/plan.pdf\" rel=\"noopener noreferrer\">plan.pdf</a></div>\n",
  "web bookmark": "Before\n\n<div data-url=\"https://example.org/\" data-title=\"Example\" data-description=\"Words\" data-type=\"bookmark\"><a href=\"https://example.org/\" rel=\"noopener noreferrer\">Example</a></div>\n",
  "table of contents": "[TOC]\n\n# One\n",
  "sub-page": "Before\n\n<div data-page-id=\"01ABC\" data-type=\"child-page\"></div>\n",
  "database": "Before\n\n<div data-prism-database=\"01ABC\" data-view=\"v1\"></div>\n",
  "mentions": "Ask <span data-type=\"mention\" class=\"prism-mention\" data-kind=\"person\" data-id=\"01ABC\" data-label=\"Ana\" data-mention-uid=\"u1\">@Ana</span> by <span data-type=\"mention\" class=\"prism-mention\" data-kind=\"date\" data-date=\"2026-10-03\" data-mention-uid=\"u2\">@2026-10-03</span>.\n",
  "coloured paragraph": "<p data-block-color=\"red\">Red <strong>bold</strong></p>\n\nPlain\n",
  "table with merged cells": "Before\n\n<table style=\"min-width: 50px;\"><colgroup><col style=\"min-width: 25px;\"><col style=\"min-width: 25px;\"></colgroup><tbody><tr><th colspan=\"2\" rowspan=\"1\"><p>Beds</p></th></tr><tr><td colspan=\"1\" rowspan=\"1\"><p>1</p></td><td colspan=\"1\" rowspan=\"1\"><p>2</p></td></tr></tbody></table>\n",
  "footnote": "Peas[^1] first.\n\n[^1]: Sugar snap, <https://example.org/x>.\n",
  "text that looks like Markdown": "1\\. not a list\n\n\\# not a heading\n\n\\* not a bullet\n\nUse \\<b> and 1 < 2, \\&amp; and a \\==b\\== [c] here for $5 or $6.\n",
};
/** Pages other programs wrote: they open for editing, and are stored as they were until somebody edits that very block. */
export const foreign: Record<string, string> = {
  "underscore style, snake_case": "Use _this_ and __that__ with snake_case_names.\n",
  "star bullets, loose": "* Peas\n\n* Beans\n",
  "mixed checkbox list, custom boxes": "- [x] Buy twine\n- Dig the bed\n- [/] Half done\n",
  "Obsidian callouts": "> [!faq]- Are beans *late*?\n> Yes.\n\n> [!recipe|wide] Soup\n> Peas.\n\n> [!note] See [[Peas]]\n> Water *early*.\n",
  "Obsidian signs": "A #tag, a %%hidden note%%, a block. ^b1\n\n![[Garden/Plan#Beds|Beds]]\n\n==late== and ==early==\n",
  "Setext heading, tilde fence, indented code": "Plan\n====\n\n~~~js\na\n~~~\n\n    b\n",
  "table, aligned, tight": row(["|Bed|Crop|", "|:--|--:|", "|1|Peas|"]),
  "a row that ends early": row(["| Bed | Crop |", "|---|---|", "| 1 |"]),
  "divider first, and another": "---\n\nIntro\n\n***\n\nRest\n",
  "price, not a formula": "Costs $5 here and $6 there.\n",
  "a formula in code": "Write `$\\alpha$` for it.\n",
  "no line end at the end": "Just this",
  "blank lines, spaces at the end": "One  \nTwo \n\n\n\nThree\n",
  "Windows line ends": "* One\r\n* Two\r\n\r\nLast.\r\n",
  "open <details>, text at once": "<details open><summary>More</summary>Words</details>\n\nAfter\n",
  "reference link": "See [the fence][f], [f] and [g].\n\n[f]: https://example.org/fence\n",
  "footnote with an address": "Peas[^1] first.\n\n[^1]: https://example.org/x\n",
  "Prism's own HTML lines, as saved before": "Before\n\n<div data-emoji=\"💡\" data-type=\"callout\"><p>Water <strong>early</strong>.</p></div>\n\n<details data-type=\"toggle\"><summary>More</summary><p>Hidden.</p></details>\n\n<div data-type=\"columns\" data-count=\"2\"><div data-type=\"column\"><p>Left</p></div><div data-type=\"column\"><p>Right</p></div></div>\n",
  "HTML page: plain": "<h2>Plan</h2><p>Plant <strong>peas</strong>.</p><ul><li><p>one</p></li></ul>",
  "HTML page: every sort of block": "<p data-block-color=\"red\">Red</p><p><strong>Bold </strong>and x<strong>\"y\"</strong>z</p><div data-emoji=\"💡\" data-type=\"callout\"><p>Water.</p></div><!-- note --><iframe src=\"https://example.org/map\"></iframe>",
};
/** What the editor has no block for stands in a locked box; the rest of the page can be edited. */
export const locked: Record<string, { body: string; parts: string[] }> = {
  "front matter": { body: "---\ntitle: Plan\ntags: [a]\n---\nPlant peas.\n", parts: ["front matter"] },
  "front matter, Windows line ends": { body: "---\r\ntitle: Plan\r\n---\r\n\r\nPlant peas.\r\n", parts: ["front matter"] },
  "hidden HTML comments": { body: "Above <!-- a --> it.\n\n<!-- keep\n\nme -->\n\nBelow\n", parts: ["HTML comment", "HTML comment"] },
  "keyboard keys, superscript": { body: "Press <kbd>Ctrl</kbd> for x<sup>2</sup>.\n", parts: ["<kbd>", "<sup>"] },
  "embedded frame": { body: "Map:\n\n<iframe src=\"https://example.org/map\"></iframe>\n", parts: ["<iframe>"] },
  "words in angle brackets, picture in a link": { body: "Put <name> in **`a` <b2>** and [![CI](https://example.org/ci.svg)](https://example.org/ci).\n", parts: ["<name>", "<b2>", "picture"] },
  "formulas": { body: "So $\\alpha + 1$ grows and\n\n$$\nx^2 \\\\\n\ny\n$$\n\nend\n", parts: ["formula", "formula"] },
  "code with spaces that count": { body: "One  two and `a  b`.\n", parts: ["code"] },
  "code with more than a language": { body: "```js title=\"a.js\"\na\n```\n\nAfter\n", parts: ["code"] },
  "footnote of two paragraphs": { body: "Peas[^1].\n\n[^1]: One.\n\n    Two.\n\nAfter\n", parts: ["footnote"] },
  "somebody else's HTML": { body: "<div class=\"box\">\n\nWords **bold**\n\n</div>\n\nAfter\n", parts: ["<div>"] },
};
/** These open read-only, and the reason names what is in the way. */
export const refused: Record<string, { body: string; why: string }> = {
  "HTML page: comment anchor": { body: "<p>A <span data-comment-id=\"c1\">noted</span> word.</p>", why: "comments anchored in the text" },
  "Markdown with a comment anchor": { body: "A <span data-comment-id=\"c1\">noted</span> word.\n", why: "comments anchored in the text" },
  "HTML page: suggested edit": { body: "<p>A <ins data-suggestion-id=\"s1\">new</ins> word.</p>", why: "suggested edits" },
};
export const samplePage = [
  "# Spring garden\n", "Notes for the *shared* bed. See [[Garden/Tools]] and [the seed list](https://example.org/seeds).\n",
  "* Peas by the fence\n* Beans in bed_two\n", "- [x] Buy twine\n- [ ] Dig the bed\n",
  row(["| Bed | Crop | Sown |", "|---|---|---|", "| 1 | Peas | March |", "| 2 | Beans | April |"]),
  "```js\nconst beds = 2;\n```\n", "> [!TIP]\n> Water **early**.\n", "Ask about the gate.\n",
].join("\n");
/** A page with the blocks Markdown has no words for, and one part the editor has no block for. */
export const blocksPage = [
  "> [!TIP] Water early\n> Before nine, see [[Garden/Plan]].\n",
  "<div class=\"columns\">\n\n<div class=\"column\">\n\n## Sow\n\n- [x] Peas\n- [ ] Beans\n\n</div>\n\n<div class=\"column\">\n\n## Buy\n\nTwine and ==six pegs==.\n\n</div>\n\n</div>\n",
  "<details>\n<summary>What failed last year</summary>\n\nKale, to the slugs.\n\n</details>\n",
  "The gate sticks in wet weather.\n", "$$\narea = 4 \\times 2.5\n$$\n",
].join("\n");
/** Beside it: a remark and a suggested edit, each its own record. */
export const remarks = (page: string) => [
  { body: "Oil the hinge first?", tags: ["prism-comment"], fields: { page, status: "open", anchor: { type: "TextQuoteSelector", exact: "gate sticks", prefix: "The ", suffix: " in wet weather." } } },
  { body: "", tags: ["prism-comment"], fields: { page, status: "open", replacement: "eight pegs", anchor: { type: "TextQuoteSelector", exact: "six pegs", prefix: "Twine and ", suffix: "." } } },
];
