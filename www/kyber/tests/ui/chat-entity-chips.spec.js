/**
 * Entity chips inside chat answers:
 *   - the full friendly name is shown (no plan-card width cap)
 *   - opening a chip's more-info dialog must not throw the history back to the top,
 *     even when HA detaches or hides the panel meanwhile
 */
import { test, expect } from "@playwright/test";
import { gotoHarness } from "./helpers.js";

const LONG_NAME = "Garden Shed Irrigation Pump Controller Total";

async function fillHistory(page) {
  await page.evaluate((longName) => {
    const panel = window.__panel;
    panel._hass.states["sensor.pump_runtime_total"] = {
      entity_id: "sensor.pump_runtime_total",
      state: "3523.0",
      attributes: { friendly_name: longName },
    };
    const history = panel.shadowRoot.getElementById("chat-history");
    for (let i = 0; i < 40; i++) {
      const msg = document.createElement("div");
      msg.className = "chat-message assistant";
      msg.textContent = `Answer ${i} `;
      msg.appendChild(panel._entityChip("sensor.pump_runtime_total"));
      history.appendChild(msg);
    }
  }, LONG_NAME);
}

async function scrollToMiddle(page) {
  return page.evaluate(() => {
    const history = window.__panel.shadowRoot.getElementById("chat-history");
    history.scrollTop = Math.round(history.scrollHeight / 3);
    history.dispatchEvent(new Event("scroll"));
    return history.scrollTop;
  });
}

const historyScrollTop = (page) =>
  page.evaluate(() => window.__panel.shadowRoot.getElementById("chat-history").scrollTop);

test.describe("Chat entity chips", () => {
  test("show the full entity name", async ({ page }) => {
    await gotoHarness(page);
    await fillHistory(page);
    const name = page.locator(".chat-message .entity-chip .entity-chip-name").first();
    await expect(name).toHaveText(LONG_NAME);
    const truncated = await name.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(truncated).toBe(false);
  });

  test("keep the history position when the panel is detached and re-attached", async ({ page }) => {
    await gotoHarness(page);
    await fillHistory(page);
    await scrollToMiddle(page);
    // Playwright scrolls the chip into view before clicking; the position after the click counts
    await page.locator(".chat-message .entity-chip").nth(10).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const before = await historyScrollTop(page);
    expect(before).toBeGreaterThan(0);
    await page.evaluate(() => {
      const panel = window.__panel;
      const parent = panel.parentNode;
      parent.removeChild(panel);
      parent.appendChild(panel);
    });
    await expect.poll(() => historyScrollTop(page)).toBe(before);
  });

  test("keep the history position when the panel is hidden and shown again", async ({ page }) => {
    await gotoHarness(page);
    await fillHistory(page);
    const before = await scrollToMiddle(page);

    await page.evaluate(() => { window.__panel.style.display = "none"; });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => { window.__panel.style.display = ""; });
    await expect.poll(() => historyScrollTop(page)).toBe(before);
  });
});
