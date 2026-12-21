/**
 * UI tests — prompts typed while an answer is running (queue) and the
 * shell-style keys on the prompt input (↑ recall, Esc cancel).
 */

import { test, expect } from "@playwright/test";
import { gotoHarness } from "./helpers.js";

/** Route /complete so each call waits until the test releases it. */
async function holdComplete(page) {
  const calls = [];
  await page.route("**/api/kyber/complete", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    calls.push({ body, release });
    const text = await released;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ response: text, plan: null, yaml_blocks: [] }),
    }).catch(() => { /* request was cancelled meanwhile */ });
  });
  await page.route("**/api/lovelace/resources", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  return calls;
}

test.describe("Prompt queue", () => {
  test("a prompt typed during an answer waits and follows as one turn", async ({ page }) => {
    const calls = await holdComplete(page);
    await gotoHarness(page);
    const input = page.locator("#prompt-input");

    await input.fill("Turn on the kitchen light");
    await input.press("Enter");
    await expect.poll(() => calls.length).toBe(1);

    await input.fill("and the hallway too");
    await input.press("Enter");
    await input.fill("dimmed to 40%");
    await input.press("Enter");

    await expect(page.locator(".queued-prompt")).toHaveCount(2);
    await expect(page.locator(".prompt-queue-hint")).toBeVisible();
    await expect(input).toHaveValue("");
    await page.screenshot({ path: test.info().outputPath("prompt-queue-waiting.png") });

    calls[0].release("Kitchen light is on.");
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1].body.prompt).toBe("and the hallway too\n\ndimmed to 40%");
    await expect(page.locator(".queued-prompt")).toHaveCount(0);
    await expect(page.locator(".chat-message.user")).toHaveText([
      "Turn on the kitchen light",
      "and the hallway too",
      "dimmed to 40%",
    ]);

    calls[1].release("Hallway is on at 40%.");
    await expect(page.locator(".chat-message.assistant").last()).toContainText("Hallway is on at 40%.");
    await page.screenshot({ path: test.info().outputPath("prompt-queue-sent.png") });
  });

  test("Esc cancels the answer and puts the queued prompt back into the input", async ({ page }) => {
    const calls = await holdComplete(page);
    await gotoHarness(page);
    const input = page.locator("#prompt-input");

    await input.fill("Slow question");
    await input.press("Enter");
    await expect.poll(() => calls.length).toBe(1);
    await input.fill("follow-up");
    await input.press("Enter");

    await input.press("Escape");
    await expect(input).toHaveValue("follow-up");
    await expect(page.locator(".queued-prompt")).toHaveCount(0);
    await expect(page.locator(".chat-message.error").last()).toContainText("Request cancelled.");
    expect(calls).toHaveLength(1);
  });
});

test.describe("Prompt history — shell-style keys", () => {
  test("↑ in multi-line text first moves the caret, then recalls", async ({ page }) => {
    await holdComplete(page);
    await gotoHarness(page);
    await page.evaluate(() => { window.__panel._promptHistory = ["earlier prompt"]; });
    const input = page.locator("#prompt-input");

    await input.click();
    await input.pressSequentially("line one");
    await input.press("Shift+Enter");
    await input.pressSequentially("line two");

    await input.press("ArrowUp");
    await expect(input).toHaveValue("line one\nline two");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("earlier prompt");
    await input.press("ArrowDown");
    await expect(input).toHaveValue("line one\nline two");
  });

  test("slash commands are recalled too", async ({ page }) => {
    await holdComplete(page);
    await gotoHarness(page);
    const input = page.locator("#prompt-input");

    await input.fill("/autopilot status");
    await input.press("Enter");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("/autopilot status");
  });
});
