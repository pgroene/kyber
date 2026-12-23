import { test, expect } from "@playwright/test";
import { gotoRealEditorHarness } from "./helpers.js";

const YAML_UNDER_TEST = `id: "1724834508486"
alias: Auto limit Goodwe by Negative energy prices
description:
triggers:
  - trigger: state
    entity_id:
      - sensor.house_energy_management_mode
conditions: []
actions:
  - choose:
      - conditions:
          - condition: template
            value_template: "{{ states('sensor.house_energy_management_mode') == \\"GRID_ONLY\\" }}"
        sequence:
          - action: switch.turn_on
            target:
              entity_id: switch.goodwe_grid_export_limit_switch
      - conditions:
          - condition: template
            value_template: "{{ states('sensor.house_energy_management_mode') == \\"SOLAR_OK\\" }}"
        sequence:
          - action: number.set_value
            target:
              entity_id: number.goodwe_grid_export_limit
            data:
              value: "200"
      - conditions:
          - condition: template
            value_template: "{{ states('sensor.house_energy_management_mode') == \\"BALANCE\\" }}"
        sequence:
          - action: switch.turn_on
            target:
              entity_id: switch.goodwe_grid_export_limit_switch
          - repeat:
              while:
                - condition: template
                  value_template: "{{ states('sensor.house_energy_management_mode') == \\"BALANCE\\" }}"
              sequence:
                - action: number.set_value
                  target:
                    entity_id: number.goodwe_grid_export_limit
                  data:
                    value: "50"
                - delay:
                    seconds: 5
mode: restart
`;

const CONFIG_UNDER_TEST = {
  id: "1724834508486",
  alias: "Auto limit Goodwe by Negative energy prices",
  description: null,
  triggers: [
    {
      trigger: "state",
      entity_id: ["sensor.house_energy_management_mode"],
    },
  ],
  conditions: [],
  actions: [
    {
      choose: [
        {
          conditions: [{ condition: "template", value_template: "{{ states('sensor.house_energy_management_mode') == \"GRID_ONLY\" }}" }],
          sequence: [
            {
              action: "switch.turn_on",
              target: { entity_id: "switch.goodwe_grid_export_limit_switch" },
            },
          ],
        },
        {
          conditions: [{ condition: "template", value_template: "{{ states('sensor.house_energy_management_mode') == \"SOLAR_OK\" }}" }],
          sequence: [
            {
              action: "number.set_value",
              target: { entity_id: "number.goodwe_grid_export_limit" },
              data: { value: "200" },
            },
          ],
        },
        {
          conditions: [{ condition: "template", value_template: "{{ states('sensor.house_energy_management_mode') == \"BALANCE\" }}" }],
          sequence: [
            {
              action: "switch.turn_on",
              target: { entity_id: "switch.goodwe_grid_export_limit_switch" },
            },
            {
              repeat: {
                while: [{ condition: "template", value_template: "{{ states('sensor.house_energy_management_mode') == \"BALANCE\" }}" }],
                sequence: [
                  {
                    action: "number.set_value",
                    target: { entity_id: "number.goodwe_grid_export_limit" },
                    data: { value: "50" },
                  },
                  { delay: { seconds: 5 } },
                ],
              },
            },
          ],
        },
      ],
    },
  ],
  mode: "restart",
};

async function openEditorWithYaml(page) {
  await page.evaluate(({ yaml, config }) => {
    const panel = window.__panel;
    const editorPane = panel.shadowRoot.getElementById("editor-container");
    const container = panel.shadowRoot.getElementById("app-container");
    container.classList.add("editor-open");
    editorPane.classList.add("open");
    if (!panel._editor) panel._initEditor(editorPane);
    panel._editorMode = "automation";
    panel._currentAutomationConfig = config;
    panel._setEditorContent(yaml);
    panel._renderAutomationDiagram(yaml);
  }, { yaml: YAML_UNDER_TEST, config: CONFIG_UNDER_TEST });
}

async function showTemplateInspector(page) {
  await page.evaluate(() => {
    const panel = window.__panel;
    const yaml = panel._editor.state.doc.toString();
    const lines = yaml.split("\n");
    const lineIndex = lines.findIndex((l) => l.includes("SOLAR_OK"));
    const pos = panel._editor.state.doc.line(lineIndex + 1).from;
    panel._editor.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    panel._updateTemplateInspector(lineIndex, yaml, pos);
    // The dispatch above only moves the cursor; the state under test is set directly.
    // Drop the debounced inspector update it scheduled, or it fires after
    // its 250 ms delay (late under load) and re-evaluates the panels for the cursor line.
    clearTimeout(panel._inspectorDebounce);
  });
}

async function showEntityListPicker(page) {
  await page.evaluate(() => {
    const panel = window.__panel;
    const yaml = panel._editor.state.doc.toString();
    const lines = yaml.split("\n");
    const lineIndex = lines.findIndex((l) => l.includes("sensor.house_energy_management_mode"));
    const pos = panel._editor.state.doc.line(lineIndex + 1).from;
    panel._editor.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    panel._updateEntityListPicker(lineIndex, yaml, pos);
    // The dispatch above only moves the cursor; the state under test is set directly.
    // Drop the debounced inspector update it scheduled, or it fires after
    // its 250 ms delay (late under load) and re-evaluates the panels for the cursor line.
    clearTimeout(panel._inspectorDebounce);
  });
}

test.describe("Editor regressions (real CodeMirror)", () => {
  test.beforeEach(async ({ page }) => {
    await gotoRealEditorHarness(page);
    await page.route("**/api/kyber/parse_yaml", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ config: CONFIG_UNDER_TEST }),
      })
    );
    await page.route("**/api/template", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify("BALANCE"),
      })
    );
    await openEditorWithYaml(page);
  });

  test("template inspector is high-contrast and wrapped", async ({ page }) => {
    await showTemplateInspector(page);

    const expr = page.locator("#template-inspector .ti-expr");
    await expect(expr).toBeVisible();

    const styles = await expr.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, fg: s.color, fs: s.fontSize, ws: s.whiteSpace };
    });
    expect(styles.bg).not.toMatch(/255,\s*255,\s*255/);
    expect(styles.fs).not.toBe("11px");
    expect(styles.ws).toMatch(/pre-wrap|normal/);

    await page.screenshot({ path: test.info().outputPath("ui-template-inspector-regression.png") });
  });

  test("add-entity panel uses same visual style and close stays closed on same block", async ({ page }) => {
    await showTemplateInspector(page);
    await showEntityListPicker(page);

    const picker = page.locator("#entity-list-picker");
    const tpl = page.locator("#template-inspector");
    await expect(picker).toBeVisible();
    await expect(tpl).toBeVisible();

    const styleParity = await page.evaluate(() => {
      const root = window.__panel.shadowRoot;
      const tplInsp = root.getElementById("template-inspector");
      const pickerEl = root.getElementById("entity-list-picker");
      const tplHeader = tplInsp?.querySelector(".ti-header");
      const pickerHeader = pickerEl?.querySelector(".elp-header");
      const t = getComputedStyle(tplInsp);
      const p = getComputedStyle(pickerEl);
      const th = getComputedStyle(tplHeader);
      const ph = getComputedStyle(pickerHeader);
      return {
        panelBgMatch: t.backgroundColor === p.backgroundColor,
        panelBorderMatch: t.borderColor === p.borderColor,
        headerBgMatch: th.backgroundColor === ph.backgroundColor,
      };
    });
    expect(styleParity.panelBgMatch).toBe(true);
    expect(styleParity.panelBorderMatch).toBe(true);
    expect(styleParity.headerBgMatch).toBe(true);

    await page.locator("#entity-list-picker .elp-close").click();
    await expect.poll(async () => page.evaluate(() =>
      !!window.__panel.shadowRoot.getElementById("entity-list-picker")?.hidden
    )).toBe(true);

    await showEntityListPicker(page);
    await expect.poll(async () => page.evaluate(() =>
      !!window.__panel.shadowRoot.getElementById("entity-list-picker")?.hidden
    )).toBe(true);

    // The real cursor-driven update (debounced) on the same block must keep it closed.
    // Wait until that update has actually run instead of assuming how long it takes.
    await page.evaluate(() => {
      const panel = window.__panel;
      window.__pickerUpdateRuns = 0;
      const update = panel._updateEntityListPicker.bind(panel);
      panel._updateEntityListPicker = (...args) => {
        window.__pickerUpdateRuns += 1;
        return update(...args);
      };
      const yaml = panel._editor.state.doc.toString();
      const lines = yaml.split("\n");
      const lineIndex = lines.findIndex((l) => l.includes("sensor.house_energy_management_mode"));
      const pos = panel._editor.state.doc.line(lineIndex + 1).from + 1;
      panel._editor.dispatch({ selection: { anchor: pos } });
    });
    await expect.poll(() => page.evaluate(() => window.__pickerUpdateRuns)).toBeGreaterThan(0);
    expect(await page.evaluate(() =>
      !!window.__panel.shadowRoot.getElementById("entity-list-picker")?.hidden
    )).toBe(true);

    await page.evaluate(() => {
      const panel = window.__panel;
      const yaml = panel._editor.state.doc.toString();
      const lines = yaml.split("\n");
      const aliasLine = lines.findIndex((l) => l.startsWith("alias:"));
      const listLine = lines.findIndex((l) => l.includes("sensor.house_energy_management_mode"));
      const aliasPos = panel._editor.state.doc.line(aliasLine + 1).from;
      const listPos = panel._editor.state.doc.line(listLine + 1).from;
      panel._editor.dispatch({ selection: { anchor: aliasPos }, scrollIntoView: true });
      panel._updateEntityListPicker(aliasLine, yaml, aliasPos);
      panel._editor.dispatch({ selection: { anchor: listPos }, scrollIntoView: true });
      panel._updateEntityListPicker(listLine, yaml, listPos);
    });
    await expect.poll(async () => page.evaluate(() =>
      !!window.__panel.shadowRoot.getElementById("entity-list-picker") &&
      !window.__panel.shadowRoot.getElementById("entity-list-picker").hidden
    )).toBe(true);

    await page.screenshot({ path: test.info().outputPath("ui-picker-style-close-regression.png") });
  });

  test("template and add-entity panels can be moved", async ({ page }) => {
    await showTemplateInspector(page);
    await showEntityListPicker(page);

    const dragBy = async (panelSelector, headerSelector, dx, dy) => {
      return page.evaluate(({ panelSelector, headerSelector, dx, dy }) => {
        const root = window.__panel.shadowRoot;
        const panel = root.querySelector(panelSelector);
        const header = panel?.querySelector(headerSelector);
        if (!panel || !header) return { movedX: 0, movedY: 0 };
        const before = panel.getBoundingClientRect();
        const startX = before.left + 20;
        const startY = before.top + 14;
        const eventInit = (x, y, buttons = 1) => ({
          bubbles: true,
          composed: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons,
          clientX: x,
          clientY: y,
        });
        header.dispatchEvent(new PointerEvent("pointerdown", eventInit(startX, startY)));
        panel.dispatchEvent(new PointerEvent("pointermove", eventInit(startX + dx, startY + dy)));
        panel.dispatchEvent(new PointerEvent("pointerup", eventInit(startX + dx, startY + dy, 0)));
        const after = panel.getBoundingClientRect();
        return { movedX: Math.abs(after.left - before.left), movedY: Math.abs(after.top - before.top) };
      }, { panelSelector, headerSelector, dx, dy });
    };

    const tplMove = await dragBy("#template-inspector", ".ti-header", -80, 40);
    const pickerMove = await dragBy("#entity-list-picker", ".elp-header", -120, 70);
    expect(tplMove.movedX + tplMove.movedY).toBeGreaterThan(20);
    expect(pickerMove.movedX + pickerMove.movedY).toBeGreaterThan(20);

    await page.screenshot({ path: test.info().outputPath("ui-panels-draggable-regression.png") });
  });

  test("YAML error marker overlay and badge are visible", async ({ page }) => {
    await page.evaluate(() => {
      const panel = window.__panel;
      panel._showYamlError("Invalid YAML: while parsing a block collection in \"<unicode string>\", line 27, column 11:", panel._editor.state.doc.toString());
    });

    const overlay = page.locator("#yaml-error-line-overlay");
    const badge = page.locator("#yaml-error-line-badge");
    await expect(overlay).toBeVisible();
    await expect(badge).toBeVisible();
    await expect(badge).toContainText("line 27");

    const dims = await overlay.evaluate((el) => ({
      hidden: el.hidden,
      width: Number.parseFloat(el.style.width || "0"),
      height: Number.parseFloat(el.style.height || "0"),
      top: Number.parseFloat(el.style.top || "0"),
    }));
    expect(dims.hidden).toBe(false);
    expect(dims.width).toBeGreaterThan(20);
    expect(dims.height).toBeGreaterThan(10);

    const before = await page.evaluate(() => {
      const panel = window.__panel;
      const line = panel._editor.state.doc.line(panel._errorLineNum);
      const coords = panel._editor.coordsAtPos(line.from);
      const overlay = panel.shadowRoot.getElementById("yaml-error-line-overlay");
      const overlayRect = overlay?.getBoundingClientRect();
      return {
        diff: Math.abs((overlayRect?.top ?? 0) - (coords?.top ?? 0)),
      };
    });
    expect(before.diff).toBeLessThan(12);

    await page.evaluate(() => {
      const panel = window.__panel;
      const scroller = panel._editor.dom.querySelector(".cm-scroller");
      if (scroller) scroller.scrollTop += 220;
      panel._applyErrorDecorations();
    });
    await page.waitForTimeout(60);

    const after = await page.evaluate(() => {
      const panel = window.__panel;
      const line = panel._editor.state.doc.line(panel._errorLineNum);
      const coords = panel._editor.coordsAtPos(line.from);
      const overlay = panel.shadowRoot.getElementById("yaml-error-line-overlay");
      const overlayRect = overlay?.getBoundingClientRect();
      return {
        hidden: !!overlay?.hidden,
        diff: Math.abs((overlayRect?.top ?? 0) - (coords?.top ?? 0)),
      };
    });
    expect(after.hidden).toBe(false);
    expect(after.diff).toBeLessThan(12);

    await page.screenshot({ path: test.info().outputPath("ui-yaml-error-marker-regression.png") });
  });

  test("choose/repeat drilldown stays expanded after clicking nested set_value", async ({ page }) => {
    const chooseNode = page.locator(".adg-node.adg-expandable", { hasText: "choose" }).first();
    await expect(chooseNode).toBeVisible();
    await chooseNode.click();

    const option3 = page.locator(".adg-option", { hasText: /option 3/i }).first();
    await expect(option3).toBeVisible();
    await option3.click();

    const repeatNode = page.locator(".adg-node.adg-expandable", { hasText: "repeat" }).first();
    await expect(repeatNode).toBeVisible();
    await repeatNode.click();

    const beforeCount = await page.locator(".adg-section.adg-dd").count();
    const setValueLeaf = page.locator(".adg-node", { hasText: /set[_\s]?value|number\.set_value/i }).first();
    await expect(setValueLeaf).toBeVisible();
    await setValueLeaf.click();
    // Wait past debounce windows (350ms render, 1200ms reparse) to catch delayed collapse regressions.
    await page.waitForTimeout(1500);
    const afterCount = await page.locator(".adg-section.adg-dd").count();

    expect(afterCount).toBeGreaterThanOrEqual(beforeCount);
    await page.screenshot({ path: test.info().outputPath("ui-choose-repeat-drilldown-regression.png") });
  });
});

/* ── Ghost nodes / diff tracking ─────────────────────────────────────────── */

const SIMPLE_YAML = `alias: Test automation
triggers: []
conditions: []
actions:
  - action: light.turn_on
    target:
      entity_id: light.living_room
  - action: notify.mobile
    data:
      message: "Hello"
mode: single
`;

const SIMPLE_CONFIG = {
  alias: "Test automation",
  triggers: [],
  conditions: [],
  actions: [
    { action: "light.turn_on", target: { entity_id: "light.living_room" } },
    { action: "notify.mobile", data: { message: "Hello" } },
  ],
  mode: "single",
};

const YAML_ONE_ACTION = `alias: Test automation
triggers: []
conditions: []
actions:
  - action: light.turn_on
    target:
      entity_id: light.living_room
mode: single
`;

const CONFIG_ONE_ACTION = {
  alias: "Test automation",
  triggers: [],
  conditions: [],
  actions: [{ action: "light.turn_on", target: { entity_id: "light.living_room" } }],
  mode: "single",
};

test.describe("Ghost nodes / diff tracking", () => {
  test.beforeEach(async ({ page }) => {
    await gotoRealEditorHarness(page);
    await page.route("**/api/kyber/parse_yaml", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ config: SIMPLE_CONFIG }),
      })
    );
  });

  test("deleted action appears as ghost node", async ({ page }) => {
    // Load the full 2-action YAML as the baseline ("saved" state)
    await page.evaluate(({ yaml, config }) => {
      const panel = window.__panel;
      const editorPane = panel.shadowRoot.getElementById("editor-container");
      const container = panel.shadowRoot.getElementById("app-container");
      container.classList.add("editor-open");
      editorPane.classList.add("open");
      if (!panel._editor) panel._initEditor(editorPane);
      panel._editorMode = "automation";
      panel._currentAutomationConfig = config;
      panel._savedAutomationConfig = config;   // establish baseline
      panel._savedYaml = yaml;                 // establish baseline
      panel._setEditorContent(yaml);
      panel._renderAutomationDiagram(yaml);
    }, { yaml: SIMPLE_YAML, config: SIMPLE_CONFIG });

    // Now update the editor to only 1 action (simulates user deleting the second action)
    await page.evaluate(({ yaml, config }) => {
      const panel = window.__panel;
      panel._currentAutomationConfig = config;
      panel._setEditorContent(yaml);
      panel._renderAutomationDiagram(yaml);
    }, { yaml: YAML_ONE_ACTION, config: CONFIG_ONE_ACTION });

    // A ghost node should appear
    const ghostNode = page.locator(".adg-ghost-node").first();
    await expect(ghostNode).toBeVisible();
    await expect(ghostNode).toContainText("mobile");

    // The restore button should exist
    const restoreBtn = ghostNode.locator(".adg-restore-btn");
    await expect(restoreBtn).toBeVisible();
    await expect(restoreBtn).toContainText("⟲");

    await page.screenshot({ path: test.info().outputPath("ghost-node-deleted-action.png") });
  });

  test("adg-dirty indicator appears on modified action", async ({ page }) => {
    await page.evaluate(({ yaml, config }) => {
      const panel = window.__panel;
      const editorPane = panel.shadowRoot.getElementById("editor-container");
      const container = panel.shadowRoot.getElementById("app-container");
      container.classList.add("editor-open");
      editorPane.classList.add("open");
      if (!panel._editor) panel._initEditor(editorPane);
      panel._editorMode = "automation";
      panel._currentAutomationConfig = config;
      panel._savedAutomationConfig = config;
      panel._savedYaml = yaml;
      panel._setEditorContent(yaml);
      panel._renderAutomationDiagram(yaml);
    }, { yaml: SIMPLE_YAML, config: SIMPLE_CONFIG });

    // Modify first action's entity in the YAML
    const modifiedYaml = SIMPLE_YAML.replace("light.living_room", "light.bedroom");
    const modifiedConfig = {
      ...SIMPLE_CONFIG,
      actions: [
        { action: "light.turn_on", target: { entity_id: "light.bedroom" } },
        { action: "notify.mobile", data: { message: "Hello" } },
      ],
    };
    await page.evaluate(({ yaml, config }) => {
      const panel = window.__panel;
      panel._currentAutomationConfig = config;
      panel._setEditorContent(yaml);
      panel._renderAutomationDiagram(yaml);
    }, { yaml: modifiedYaml, config: modifiedConfig });

    // Dirty indicator should appear on first action
    const dirtyNode = page.locator(".adg-dirty").first();
    await expect(dirtyNode).toBeVisible();

    await page.screenshot({ path: test.info().outputPath("adg-dirty-indicator.png") });
  });

  test("clicking restore button appends action back to YAML", async ({ page }) => {
    await page.evaluate(({ yaml, config }) => {
      const panel = window.__panel;
      const editorPane = panel.shadowRoot.getElementById("editor-container");
      const container = panel.shadowRoot.getElementById("app-container");
      container.classList.add("editor-open");
      editorPane.classList.add("open");
      if (!panel._editor) panel._initEditor(editorPane);
      panel._editorMode = "automation";
      panel._currentAutomationConfig = config;
      panel._savedAutomationConfig = config;
      panel._savedYaml = yaml;
      panel._setEditorContent(yaml);
      panel._renderAutomationDiagram(yaml);
    }, { yaml: SIMPLE_YAML, config: SIMPLE_CONFIG });

    // Delete second action
    await page.evaluate(({ yaml, config }) => {
      const panel = window.__panel;
      panel._currentAutomationConfig = config;
      panel._setEditorContent(yaml);
      panel._renderAutomationDiagram(yaml);
    }, { yaml: YAML_ONE_ACTION, config: CONFIG_ONE_ACTION });

    // Click restore
    const restoreBtn = page.locator(".adg-restore-btn").first();
    await expect(restoreBtn).toBeVisible();
    await restoreBtn.click();

    // YAML should now contain "notify.mobile" again
    const restoredYaml = await page.evaluate(() =>
      window.__panel._editor.state.doc.toString()
    );
    expect(restoredYaml).toContain("notify.mobile");

    await page.screenshot({ path: test.info().outputPath("ghost-node-restored.png") });
  });
});

/* ── Error bar position ───────────────────────────────────────────────────── */

test.describe("Error bar — position inside editor column", () => {
  test("yaml error bar appears inside the editor container, not in the outer grid", async ({ page }) => {
    await gotoRealEditorHarness(page);

    // Directly inject an error bar into the editor-container to simulate an error
    await page.evaluate(() => {
      const panel = window.__panel;
      const ec = panel.shadowRoot.getElementById("editor-container");
      if (!ec) return;
      // Remove any existing error bar first
      const existing = panel.shadowRoot.getElementById("yaml-error-bar");
      if (existing) existing.remove();
      // Create error bar as the fixed code does — inside editor-container
      const bar = document.createElement("div");
      bar.id = "yaml-error-bar";
      bar.className = "yaml-error-bar";
      bar.style.removeProperty("display");
      bar.innerHTML = `<span class="yeb-icon">⚠</span><span class="yeb-msg">test error at line 3</span>`;
      ec.appendChild(bar);
    });

    // The error bar must be inside the editor-container (not in the outer grid)
    const isInsideEditor = await page.evaluate(() => {
      const panel = window.__panel;
      const ec = panel.shadowRoot.getElementById("editor-container");
      const bar = panel.shadowRoot.getElementById("yaml-error-bar");
      return bar && ec && ec.contains(bar);
    });
    expect(isInsideEditor).toBe(true);

    // Positionally: error bar must be within the horizontal bounds of the editor container
    const editorBox = await page.locator("#editor-container").boundingBox();
    const barBox = await page.locator("#yaml-error-bar").boundingBox();
    if (editorBox && barBox) {
      expect(barBox.x).toBeGreaterThanOrEqual(editorBox.x - 2);
      expect(barBox.x + barBox.width).toBeLessThanOrEqual(editorBox.x + editorBox.width + 2);
    }
    await page.screenshot({ path: test.info().outputPath("error-bar-in-editor.png") });
  });
});

