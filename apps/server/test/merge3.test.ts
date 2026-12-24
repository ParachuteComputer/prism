import test from "node:test";
import assert from "node:assert/strict";
import { merge3, mergeClean, resolveMerge, splitUnits } from "@prism/core/merge3";

test("what merges and what asks", () => {
  const base = "# T\n\nOne.\n\nTwo.\n\n- a\n- b\n- c\n\n```js\nx\n\ny\n```\n\nEnd.\n";
  const r = (a: string, b: string) => base.replace(a, b);
  assert.equal(mergeClean(r("One.", "One!"), base, r("Two.", "Two!")), r("One.", "One!").replace("Two.", "Two!"));
  assert.equal(mergeClean(r("- a", "- A"), base, r("- c", "- C")), r("- a", "- A").replace("- c", "- C"));
  assert.equal(mergeClean(r("One.\n\n", ""), base, r("End.", "End!")), r("One.\n\n", "").replace("End.", "End!"));
  assert.equal(mergeClean(r("One.", "One!"), base, r("One.", "One!")), r("One.", "One!"), "the same edit twice is one edit");
  assert.equal(mergeClean(r("One.", "One, you."), base, r("One.", "One, me.")), null);
  assert.equal(mergeClean(r("\nx\n", "\nX\n"), base, r("\ny\n", "\nY\n")), null, "one code block is one thing");
  assert.equal(mergeClean("Long line one\nwrapped here.\n", "Long line\nwrapped.\n", "Long line\nwrapped there.\n"), null, "one wrapped paragraph is one thing");
  assert.equal(mergeClean(r("One.\n\n", ""), base, r("One.", "One!")), null, "removed here, edited there");
  const m = merge3(r("One.", "One, you."), base, r("One.", "One, me."));
  assert.equal(resolveMerge(m, () => "both"), r("One.", "One, me.\n\nOne, you."));
  const t = "| A |\n| --- |\n| 1 |\n| 2 |\n";
  assert.equal(resolveMerge(merge3(t.replace("1", "1m"), t, t.replace("1", "1t")), () => "both"), "| A |\n| --- |\n| 1t |\n| 1m |\n| 2 |\n");
  assert.equal(resolveMerge(m, () => "mine"), r("One.", "One, you."));
});

test("random edits: a clean merge holds every line either side wrote; choosing a side is never glue", () => {
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let clean = 0;
  for (let i = 0; i < 4000; i++) {
    const base = Array.from({ length: 3 + rnd(8) }, (_, k) => (rnd(3) ? `Paragraph ${k}.` : `- item ${k}\n- item ${k}b`));
    const edit = (who: string) => { const p = [...base]; for (let k = 0; k <= rnd(2); k++) { const at = rnd(p.length); [() => (p[at] += ` ${who}${k}`), () => p.splice(at, 0, `New ${who}${k}.`), () => p.splice(at, 1)][rnd(3)]!(); } return p.join("\n\n") + "\n"; };
    const b = base.join("\n\n") + "\n", mine = edit("M"), theirs = edit("T");
    assert.equal(splitUnits(mine).join("\n"), mine);
    const m = merge3(mine, b, theirs), was = new Set(b.split("\n"));
    const both = resolveMerge(m, () => "both").split("\n");
    for (const line of [...mine.split("\n"), ...theirs.split("\n")]) if (!was.has(line)) assert.ok(both.includes(line), `${line} lost\n${mine}\n---\n${theirs}`);
    if (m.clean) clean++;
    assert.equal(mergeClean(b, b, theirs), theirs); assert.equal(mergeClean(mine, b, b), mine);
  }
  assert.ok(clean > 400, `only ${clean} clean`);
});
