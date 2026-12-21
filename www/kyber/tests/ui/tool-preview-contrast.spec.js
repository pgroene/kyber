import { test, expect } from "@playwright/test";
import { gotoHarness } from "./helpers.js";

// The expanded raw result under a tool call (shown when the preview is cut
// off and cannot be parsed into the entity grid) used a light fallback
// background while inheriting light-grey text from a dark theme.

function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const THEMES = {
  dark: { "--primary-text-color": "#e1e1e1", "--primary-background-color": "#111111", "--secondary-text-color": "#9b9b9b", "--divider-color": "rgba(225,225,225,0.12)" },
  light: { "--primary-text-color": "#212121", "--primary-background-color": "#fafafa", "--secondary-text-color": "#727272", "--divider-color": "rgba(0,0,0,0.12)" },
};

for (const [name, vars] of Object.entries(THEMES)) {
  test(`expanded tool result is readable in the ${name} theme`, async ({ page }) => {
    await gotoHarness(page);
    const colors = await page.evaluate((themeVars) => {
      const panel = window.__panel;
      for (const [k, v] of Object.entries(themeVars)) panel.style.setProperty(k, v);
      panel._showThinking();
      panel._renderProgressEvent({ type: "tool_call", name: "search_entities", args: { queries: ["pv"] } });
      panel._renderProgressEvent({
        type: "tool_result", name: "search_entities", summary: "27 hits",
        preview: '{"input_boolean.battery_mode": {"name": "Battery mode", "state": "off"}, "sensor.battery_level": {"na…',
      });
      const item = [...panel.shadowRoot.querySelectorAll(".thinking-event")].pop();
      item.click();
      const pre = item.querySelector(".thinking-tool-preview");
      const style = getComputedStyle(pre);
      return { text: style.color, bg: style.backgroundColor };
    }, vars);
    const rgb = (s) => s.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
    expect(contrast(rgb(colors.text), rgb(colors.bg))).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: test.info().outputPath(`tool-preview-${name}.png`) });
  });
}
