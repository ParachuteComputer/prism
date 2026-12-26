import { test, expect } from "@playwright/test";
const path = "/e2e-fixtures/workspace.html?session&events";
test("a failed first read explains the connection problem and retries the same tab", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => {
    (window as any).prismFixtureControls.noteStatus["field-notes"] = 503;
    (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document");
  });
  await expect(page.getByRole("heading", { name: "Couldn’t open this document" })).toBeVisible();
  await page.evaluate(() => delete (window as any).prismFixtureControls.noteStatus["field-notes"]);
  await page.getByRole("button", { name: "Retry document" }).click();
  await expect(page.getByText("Useful observations from our last conversation.")).toBeVisible();
  expect(await page.evaluate(() => (window as any).prismFixtureUI.getState().openTabs.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).prismFixtureWrites)).toEqual([]);
});

test("a confirmed access revocation hides cached text and details, then retry requires fresh access", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  await expect(page.getByText("Useful observations from our last conversation.")).toBeVisible();
  await page.evaluate(() => {
    (window as any).prismFixtureControls.noteStatus["field-notes"] = 403;
    (window as any).prismFixtureInvalidate("field-notes");
  });
  await expect(page.getByRole("heading", { name: "Document unavailable" })).toBeVisible();
  await expect(page.locator(".tiptap")).toHaveCount(0);
  await expect(page.getByText("Useful observations from our last conversation.")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).prismFixtureUI.getState().openTabs[0].title)).toBe("Unavailable document");
  await page.getByRole("button", { name: "Retry document" }).click();
  await expect(page.getByRole("heading", { name: "Document unavailable" })).toBeVisible();
  await page.evaluate(() => delete (window as any).prismFixtureControls.noteStatus["field-notes"]);
  await page.getByRole("button", { name: "Retry document" }).click();
  await expect(page.getByText("Useful observations from our last conversation.")).toBeVisible();
  expect(await page.evaluate(() => (window as any).prismFixtureUI.getState().openTabs[0].title)).toBe("Field notes");
  expect(await page.evaluate(() => (window as any).prismFixtureWrites)).toEqual([]);
});

test("temporary background read failures retain the same editor and unsaved draft", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]");
  await expect(editor).toBeVisible();
  await editor.press("ControlOrMeta+End");
  await editor.pressSequentially(" DRAFT_DURING_RECHECK");
  await page.evaluate(() => {
    (window as any).prismEditorBeforeFailure = document.querySelector(".tiptap");
    (window as any).prismFixtureControls.noteStatus["field-notes"] = 503;
    (window as any).prismFixtureInvalidate("field-notes");
  });
  await expect.poll(() => page.evaluate(() => (window as any).prismFixtureReads.filter((id: string) => id === "field-notes").length)).toBeGreaterThan(3);
  await expect(editor).toContainText("DRAFT_DURING_RECHECK");
  expect(await page.evaluate(() => (window as any).prismEditorBeforeFailure === document.querySelector(".tiptap"))).toBe(true);
  await expect(page.getByRole("heading", { name: "Couldn’t open this document" })).toHaveCount(0);
});

async function drafts(page: import("@playwright/test").Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("prism-web", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const rows = await new Promise<any[]>((resolve, reject) => { const request = db.transaction("outbox").objectStore("outbox").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    db.close(); return rows;
  });
}

test("a pending autosave stays in its original vault when the editor unmounts during a switch", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]");
  await expect(editor).toBeVisible();
  await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 5_000)); // ahead of now: the page clock runs while the call travels
  await editor.press("ControlOrMeta+End");
  await editor.pressSequentially(" ORIGINAL_VAULT_DRAFT");
  await page.evaluate(() => (window as any).prismFixtureSwitchVault("secondary"));
  await expect.poll(async () => (await drafts(page)).length).toBe(1);
  const [draft] = await drafts(page);
  expect(draft.state).toBe("blocked");
  expect(draft.scope.vault).toBe("primary");
  expect(draft.scope.actor).toBe("user:owner@example.test");
  expect(JSON.parse(draft.body).content).toContain("ORIGINAL_VAULT_DRAFT");
  expect(await page.evaluate(() => (window as any).prismFixtureWrites)).toEqual([]);
  await page.clock.resume();
  await page.evaluate(() => (window as any).prismFixtureSwitchVault("primary"));
  await page.evaluate(async () => { const modulePath = "/src/offline/outbox.ts"; const module = await import(/* @vite-ignore */ modulePath); await module.flush(); });
  expect(await page.evaluate(() => (window as any).prismFixtureWrites)).toEqual([]);
  expect((await drafts(page))[0].state).toBe("blocked");
  await expect(page.getByText("Useful observations from our last conversation.")).toBeVisible();
});

test("account-switch cleanup cannot submit the previous account's pending draft", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]");
  await expect(editor).toBeVisible();
  await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 5_000)); // ahead of now: the page clock runs while the call travels
  await editor.press("ControlOrMeta+End");
  await editor.pressSequentially(" ORIGINAL_ACCOUNT_DRAFT");
  await page.evaluate(() => (window as any).prismFixtureSwitchActor("second@example.test"));
  await expect.poll(async () => (await drafts(page)).length).toBe(1);
  const [draft] = await drafts(page);
  expect(draft.scope.actor).toBe("user:owner@example.test");
  expect(draft.state).toBe("blocked");
  expect(JSON.parse(draft.body).content).toContain("ORIGINAL_ACCOUNT_DRAFT");
  const status = await page.evaluate(async (scope) => {
    const modulePath = "/src/parachute/rest.ts";
    const rest = await import(/* @vite-ignore */ modulePath);
    try {
      await rest.updateNote("field-notes", { content: "MUST_NOT_SEND" }, { expectedScope: JSON.stringify([scope.api, scope.workspace, scope.vault, "owner@example.test"]) });
      return 200;
    } catch (error) { return (error as { status?: number }).status; }
  }, draft.scope);
  expect(status).toBe(403);
  expect(await page.evaluate(() => (window as any).prismFixtureWrites)).toEqual([]);
  await page.clock.resume();
});

test("a denied save retains a recoverable draft without reporting a remote save", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]");
  await expect(editor).toBeVisible();
  await page.evaluate(() => (window as any).prismFixtureControls.rejectWrite = true);
  await editor.press("ControlOrMeta+End");
  await editor.pressSequentially(" DENIED_SAVE_DRAFT");
  await editor.press("ControlOrMeta+s");
  await expect(page.getByText("Your draft is saved on this device for review in the original workspace. It has not been sent.")).toBeVisible();
  const [draft] = await drafts(page);
  expect(draft.state).toBe("blocked");
  expect(JSON.parse(draft.body).content).toContain("DENIED_SAVE_DRAFT");
  await page.evaluate(async (draft) => {
    const modulePath = "/src/parachute/rest.ts"; const module = await import(/* @vite-ignore */ modulePath);
    const audience = JSON.stringify([draft.scope.api, draft.scope.workspace, draft.scope.vault, "owner@example.test"]);
    await Promise.all([1, 2].map(() => module.preserveDraft("field-notes", JSON.parse(draft.body).content, audience)));
  }, draft);
  expect(await drafts(page)).toHaveLength(1);
  await page.reload();
  await expect(page.getByText("Useful observations from our last conversation.")).toBeVisible();
  await expect(page.locator(".tiptap")).toContainText("DENIED_SAVE_DRAFT");
  expect(await page.evaluate(async () => (await (await fetch("/api/notes/field-notes")).json()).content.includes("DENIED_SAVE_DRAFT"))).toBe(false);
  expect(await page.evaluate(() => (window as any).prismFixtureWrites)).toEqual([]);
  expect((await drafts(page))[0].state).toBe("blocked");
});

for (const closed of [false, true]) {
  test(`words typed during a slow save that is refused are in the kept draft too${closed ? ", also when the page is closed meanwhile" : ""}`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
    const editor = page.locator(".tiptap[contenteditable=true]");
    await expect(editor).toBeVisible();
    await page.evaluate(() => {
      const w = window as any, real = window.fetch; w.prismFixtureControls.rejectWrite = true; w.sends = 0;
      const held = new Promise<void>((ok) => { w.release = ok; });
      window.fetch = async (input, init) => { if (init?.method === "PATCH" && String(input).includes("field-notes")) { w.sends++; await held; } return real(input, init); };
    });
    await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 5_000)); // ahead of now: the page clock runs while the call travels
    await editor.press("ControlOrMeta+End");
    await editor.pressSequentially(" FIRST_WORDS");
    await editor.press("ControlOrMeta+s");
    await expect.poll(() => page.evaluate(() => (window as any).sends)).toBe(1);
    await editor.pressSequentially(" LATER_WORDS");
    if (closed) await page.evaluate(() => (window as any).prismFixtureUI.getState().closeAllTabs());
    else await page.clock.runFor(3_000); // autosave's own turn comes, and waits for the slow save
    await page.evaluate(() => (window as any).release());
    await expect.poll(async () => JSON.parse((await drafts(page)).at(-1)?.body ?? "{}").content ?? "").toContain("FIRST_WORDS LATER_WORDS");
    // The refused text waits for review, and the newer one behind it: neither is sent.
    expect((await drafts(page)).map((d) => d.state)).toEqual(["blocked", "queued"]);
    if (!closed) {
      await page.clock.runFor(3_000);
      await expect(page.locator(".document-save-footer")).toContainText("It has not been sent.");
      await expect(page.locator(".document-save-footer")).not.toContainText(/Saved \d/);
    }
    expect(await page.evaluate(() => (window as any).sends)).toBe(1);
    if (closed) return;
    // Access is back and the draft is applied: both go out, and the page no longer says they haven't.
    await page.clock.resume();
    await page.evaluate(async ({ id, body }) => {
      (window as any).prismFixtureControls.rejectWrite = false;
      const now = await (await fetch("/api/notes/field-notes")).json(), modulePath = "/src/offline/outbox.ts";
      await (await import(/* @vite-ignore */ modulePath)).resolveConflict(id, body, now.updatedAt);
    }, (await drafts(page))[0]);
    await expect.poll(async () => (await drafts(page)).length).toBe(0);
    expect(await page.evaluate(async () => (await (await fetch("/api/notes/field-notes")).json()).content)).toContain("FIRST_WORDS LATER_WORDS");
    await expect(page.locator(".document-save-footer")).not.toContainText("It has not been sent.");
  });
}

/** Access is back, and the person applies the draft that was kept. */
const applyDraft = async (page: import("@playwright/test").Page) => {
  await page.evaluate(async ({ id, body }) => {
    (window as any).prismFixtureControls.rejectWrite = false;
    const now = await (await fetch("/api/notes/field-notes")).json(), modulePath = "/src/offline/outbox.ts";
    await (await import(/* @vite-ignore */ modulePath)).resolveConflict(id, body, now.updatedAt);
  }, (await drafts(page))[0]);
  await expect.poll(async () => (await drafts(page)).length).toBe(0);
};
/** What another tab does when the person throws the draft away there. */
const emptyOutbox = (page: import("@playwright/test").Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open("prism-web", 2); r.onsuccess = () => ok(r.result); });
  await new Promise<void>((ok) => { const tx = db.transaction("outbox", "readwrite"); tx.objectStore("outbox").clear(); tx.oncomplete = () => ok(); }); db.close();
});
const storedText = (page: import("@playwright/test").Page) => page.evaluate(async () => (await (await fetch("/api/notes/field-notes")).json()).content as string);

test("a refused draft applied without typing on: the notice goes, and the page takes later changes again", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]"), footer = page.locator(".document-save-footer");
  await expect(editor).toBeVisible();
  await page.evaluate(() => (window as any).prismFixtureControls.rejectWrite = true);
  await editor.press("ControlOrMeta+End"); await editor.pressSequentially(" APPLIED_LATER"); await editor.press("ControlOrMeta+s");
  await expect(footer).toContainText("It has not been sent.");
  await applyDraft(page); expect(await storedText(page)).toContain("APPLIED_LATER");
  await expect(footer).not.toContainText("It has not been sent.");
  await editor.blur();
  await page.evaluate(async () => {
    await fetch("/api/notes/field-notes", { method: "PATCH", body: JSON.stringify({ content: "<p>Changed by somebody else.</p>" }) });
    (window as any).prismFixtureInvalidate("field-notes");
  });
  await expect(editor).toContainText("Changed by somebody else.");
});

for (const closed of [false, true]) {
  test(`an edit undone during a slow save that is refused stays undone${closed ? ", also when the page is closed meanwhile" : ""}`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
    const editor = page.locator(".tiptap[contenteditable=true]");
    await expect(editor).toBeVisible();
    await editor.press("ControlOrMeta+End"); await editor.pressSequentially(" SAVED."); await editor.press("ControlOrMeta+s");
    await expect(page.locator(".document-save-footer")).toContainText(/Saved \d/); await page.waitForTimeout(700); // the next words are an undo step of their own
    const before = await editor.innerText();
    await page.evaluate(() => {
      const w = window as any, real = window.fetch; w.prismFixtureControls.rejectWrite = true; w.sends = 0;
      const held = new Promise<void>((ok) => { w.release = ok; });
      window.fetch = async (input, init) => { if (init?.method === "PATCH" && String(input).includes("field-notes")) { w.sends++; await held; } return real(input, init); };
    });
    await editor.pressSequentially(" TAKEN_BACK"); await editor.press("ControlOrMeta+s");
    await expect.poll(() => page.evaluate(() => (window as any).sends)).toBe(1);
    await editor.press("ControlOrMeta+z"); await expect(editor).not.toContainText("TAKEN_BACK"); expect(await editor.innerText()).toBe(before);
    if (closed) await page.evaluate(() => (window as any).prismFixtureUI.getState().closeAllTabs());
    await page.evaluate(() => (window as any).release());
    // The refused text waits for review, and the undone one behind it.
    await expect.poll(async () => (await drafts(page)).map((d) => [d.state, d.body.includes("TAKEN_BACK")])).toEqual([["blocked", true], ["queued", false]]);
    await applyDraft(page); const end = await storedText(page); expect(end).toContain("SAVED."); expect(end).not.toContain("TAKEN_BACK");
  });
}

for (const [status, says] of [[403, "It has not been sent."], [409, "open “Needs review”"]] as const) {
  test(`a draft that waits after a ${status} doesn't hide somebody else's edit once another tab lets it go`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
    const editor = page.locator(".tiptap[contenteditable=true]"), footer = page.locator(".document-save-footer");
    await expect(editor).toBeVisible();
    await editor.press("ControlOrMeta+End"); await editor.pressSequentially(" SAVED."); await editor.press("ControlOrMeta+s"); await expect(footer).toContainText(/Saved \d/);
    await page.evaluate(async (status) => {
      await fetch("/api/notes/field-notes", { method: "PATCH", body: JSON.stringify({ content: "<p>Theirs.</p>" }) });
      const c = (window as any).prismFixtureControls; c.rejectWriteStatus = status; c.rejectWrite = true;
    }, status);
    await editor.pressSequentially(" MINE"); await editor.press("ControlOrMeta+s"); await expect(footer).toContainText(says);
    const reads = () => page.evaluate(() => (window as any).prismFixtureReads.filter((id: string) => id === "field-notes").length);
    const readAgain = async () => { const before = await reads(); await expect.poll(async () => { await page.evaluate(() => (window as any).prismFixtureInvalidate("field-notes")); await page.waitForTimeout(2000); /* events are gathered for half a second */ return reads(); }, { timeout: 20_000 }).toBeGreaterThan(before); await page.waitForTimeout(1000); };
    // Read while the draft waits, the page shows the draft under the newest revision: not one this editor has seen.
    await readAgain();
    await emptyOutbox(page); await readAgain();
    await expect(page.getByTestId("remote-update-review")).toContainText("Theirs."); await expect(editor).toContainText("MINE");
  });
}

test("a clash after a refusal stays a question: saving again neither renames it nor asks twice", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]"), footer = page.locator(".document-save-footer");
  await expect(editor).toBeVisible();
  await page.evaluate(() => (window as any).prismFixtureControls.rejectWrite = true);
  await editor.press("ControlOrMeta+End"); await editor.pressSequentially(" REFUSED"); await editor.press("ControlOrMeta+s");
  await expect(footer).toContainText("It has not been sent.");
  await emptyOutbox(page);
  await page.evaluate(async () => {
    const c = (window as any).prismFixtureControls; c.rejectWrite = false;
    await fetch("/api/notes/field-notes", { method: "PATCH", body: JSON.stringify({ content: "<p>Theirs.</p>" }) }); c.rejectWriteStatus = 409; c.rejectWrite = true;
  });
  await editor.pressSequentially(" CLASH"); await editor.press("ControlOrMeta+s");
  await expect(footer).toContainText("open “Needs review”");
  await editor.press("ControlOrMeta+s"); await page.waitForTimeout(1500);
  await expect(footer).toContainText("open “Needs review”"); expect((await drafts(page)).map((d) => d.state)).toEqual(["conflict"]);
  // More words wait behind the question: not "Saved".
  await editor.pressSequentially(" MORE"); await editor.press("ControlOrMeta+s");
  await expect.poll(async () => (await drafts(page)).map((d) => d.state)).toEqual(["conflict", "queued"]);
  await expect(footer).toContainText("It has not been sent."); await expect(footer).not.toContainText(/Saved \d/);
});

test("the notice about an unsent draft stays when the page only moved on without it", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]"), footer = page.locator(".document-save-footer");
  await expect(editor).toBeVisible();
  await page.evaluate(() => (window as any).prismFixtureControls.rejectWrite = true);
  await editor.press("ControlOrMeta+End"); await editor.pressSequentially(" ONLY_HERE"); await editor.press("ControlOrMeta+s");
  await expect(footer).toContainText("It has not been sent.");
  // Another tab threw the draft away, and somebody changed a field of the page: its text is still the old one.
  await emptyOutbox(page);
  const reads = await page.evaluate(async () => {
    const w = window as any; w.prismFixtureControls.rejectWrite = false;
    await fetch("/api/notes/field-notes", { method: "PATCH", body: JSON.stringify({ metadata: { mood: "calm" } }) });
    const before = w.prismFixtureReads.filter((id: string) => id === "field-notes").length; w.prismFixtureInvalidate("field-notes"); return before;
  });
  await expect.poll(() => page.evaluate(() => (window as any).prismFixtureReads.filter((id: string) => id === "field-notes").length)).toBeGreaterThan(reads);
  await page.waitForTimeout(1500);
  await expect(footer).toContainText("It has not been sent."); await expect(editor).toContainText("ONLY_HERE");
});

test("a local draft-storage failure keeps the editor's text and never claims it was preserved", async ({ page }) => {
  await page.goto(path);
  await page.evaluate(() => (window as any).prismFixtureUI.getState().openTab("field-notes", "Field notes", "document"));
  const editor = page.locator(".tiptap[contenteditable=true]");
  await expect(editor).toBeVisible();
  await page.evaluate(() => {
    (window as any).prismFixtureControls.rejectWrite = true;
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args: Parameters<typeof original>) {
      if (this.name === "prism-web" && args[1] === "readwrite") throw new DOMException("Fixture quota", "QuotaExceededError");
      return original.apply(this, args);
    };
  });
  await editor.pressSequentially("KEEP_UNSAVED_DRAFT ");
  await editor.press("ControlOrMeta+s");
  await expect(page.getByText("Your draft could not be saved on this device. Keep this page open and copy your changes before leaving.")).toBeVisible();
  await expect(editor).toContainText("KEEP_UNSAVED_DRAFT");
  expect(await drafts(page)).toEqual([]);
});
