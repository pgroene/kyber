/**
 * Integration tests for the unsaved-draft handling of the YAML editor.
 *
 * Covers:
 *   - Loading an automation does not store an unchanged text as a draft
 *   - A stored draft equal to HA's config is dropped on restore (no badge)
 *   - A differing draft is restored with the draft badge in the editor head
 *   - "Discard draft" reloads HA's config and hides the badge
 *   - Saving and closing hide the badge
 */

import { makePanel } from "../helpers.js";

const CONFIG = { id: "sunup", alias: "Sunup", mode: "single", triggers: [], actions: [] };

function stubEditor(element) {
  // Pre-stub _editor so _initEditor (which uses CodeMirror) is not called
  let doc = "";
  element._editor = {
    state: { doc: { toString: () => doc } },
    requestMeasure: vi.fn(),
    dispatch: vi.fn(({ changes }) => { doc = changes.insert; }),
  };
}

function storeSession(draftYaml) {
  sessionStorage.setItem("kyber_editor_open", JSON.stringify({ id: "sunup", mode: "automation", title: "Sunup" }));
  if (draftYaml != null) {
    sessionStorage.setItem("kyber_editor_draft", JSON.stringify({ id: "sunup", yaml: draftYaml }));
  }
}

async function restore(draftYaml) {
  const { element, hass } = makePanel();
  stubEditor(element);
  hass.callApi.mockResolvedValue(CONFIG);
  storeSession(draftYaml);
  element._editorRestored = false;
  await element._restoreEditorState();
  return { element, hass };
}

const $ = (element, id) => element.shadowRoot.getElementById(id);

describe("editor draft", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "",
      json: async () => ({ config: CONFIG }),
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("does not store the text HA delivered as a draft", () => {
    const { element } = makePanel();
    element._currentAutomationId = "sunup";
    element._savedYaml = "alias: Sunup\n";
    sessionStorage.setItem("kyber_editor_draft", JSON.stringify({ id: "sunup", yaml: "old" }));
    element._saveEditorDraft("alias: Sunup\n");
    expect(sessionStorage.getItem("kyber_editor_draft")).toBeNull();
    element._saveEditorDraft("alias: Sunup changed\n");
    expect(JSON.parse(sessionStorage.getItem("kyber_editor_draft")).yaml).toBe("alias: Sunup changed\n");
  });

  it("drops a stored draft that equals HA's config and shows no badge", async () => {
    const { element: probe } = makePanel();
    const unchanged = probe._stripEmptyYamlBlocks(probe._configToYaml(CONFIG));
    const { element } = await restore(unchanged);
    expect($(element, "editor-draft-badge").hidden).toBe(true);
    expect(sessionStorage.getItem("kyber_editor_draft")).toBeNull();
    expect(element._dirty).toBe(false);
    expect($(element, "editor-status").textContent).not.toContain("draft");
  });

  it("restores a differing draft with the badge in the editor head", async () => {
    const { element } = await restore("alias: Sunup edited\n");
    const badge = $(element, "editor-draft-badge");
    expect(badge.hidden).toBe(false);
    expect(badge.closest(".editor-head")).not.toBeNull();
    expect(badge.title).toContain("Restored unsaved draft");
    expect(element._editor.state.doc.toString()).toBe("alias: Sunup edited\n");
    expect(element._dirty).toBe(true);
    expect($(element, "btn-save").disabled).toBe(false);
    // The notice lives in the badge, not in the status chip of the bottom bar
    expect($(element, "editor-status").textContent).toBe("");
  });

  it("opens the popover on badge click and closes it again", async () => {
    const { element } = await restore("alias: Sunup edited\n");
    const pop = $(element, "editor-draft-pop");
    expect(pop.hidden).toBe(true);
    $(element, "editor-draft-badge").click();
    expect(pop.hidden).toBe(false);
    expect(pop.textContent).toContain("Discard draft");
    $(element, "editor-draft-badge").click();
    expect(pop.hidden).toBe(true);
  });

  it("discards the draft and shows HA's config", async () => {
    const { element, hass } = await restore("alias: Sunup edited\n");
    $(element, "editor-draft-badge").click();
    await element._discardEditorDraft();
    expect(hass.callApi).toHaveBeenLastCalledWith("GET", "config/automation/config/sunup");
    expect(element._editor.state.doc.toString()).toBe(element._savedYaml);
    expect(element._dirty).toBe(false);
    expect($(element, "editor-draft-badge").hidden).toBe(true);
    expect($(element, "editor-draft-pop").hidden).toBe(true);
    expect(sessionStorage.getItem("kyber_editor_draft")).toBeNull();
  });

  it("hides the badge after saving", async () => {
    const { element } = await restore("alias: Sunup edited\n");
    await element._saveAutomation();
    expect($(element, "editor-draft-badge").hidden).toBe(true);
  });

  it("hides the badge when the editor is closed", async () => {
    const { element } = await restore("alias: Sunup edited\n");
    element._closeEditor();
    expect($(element, "editor-draft-badge").hidden).toBe(true);
    expect($(element, "editor-context-label").title).toBe("");
  });

  it("puts the full breadcrumb into the tooltip", async () => {
    const { element } = await restore(null);
    expect($(element, "editor-context-label").title).toBe("automation > Sunup");
  });
});
