/**
 * Unit tests for the prompt history recalled with ↑/↓ (prompt-input-mixin.js).
 *
 * Covers:
 *   - appendPrompt: direct repeats kept once, capped at PROMPT_HISTORY_MAX
 *   - Typed prompts, slash commands included, are recorded and sent to the
 *     session on the server; chips are not recorded
 *   - ↑ only from the first line, ↓ only from the last; the draft comes back
 *   - Autocomplete keeps the arrow keys while its list is open
 *   - The stored history of the session is loaded with the chat history
 *   - A slash-help fill keeps the replaced draft reachable with ↑
 */

import { makePanel } from "../helpers.js";
import { appendPrompt, PROMPT_HISTORY_MAX } from "kyber-www/src/prompt-input-mixin.js";

describe("appendPrompt", () => {
  it("appends trimmed prompts, newest last", () => {
    expect(appendPrompt(["a"], "  b  ")).toEqual(["a", "b"]);
  });

  it("keeps a direct repeat once but allows an earlier one again", () => {
    expect(appendPrompt(["a", "b"], "b")).toEqual(["a", "b"]);
    expect(appendPrompt(["a", "b"], "a")).toEqual(["a", "b", "a"]);
  });

  it("ignores empty prompts", () => {
    expect(appendPrompt(["a"], "   ")).toEqual(["a"]);
  });

  it("drops the oldest beyond the cap", () => {
    const full = Array.from({ length: PROMPT_HISTORY_MAX }, (_, i) => `p${i}`);
    const next = appendPrompt(full, "new");
    expect(next).toHaveLength(PROMPT_HISTORY_MAX);
    expect(next[0]).toBe("p1");
    expect(next[next.length - 1]).toBe("new");
  });
});

function setup(history = []) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => "", json: async () => ({ response: "ok" }) }));
  const { element, hass } = makePanel();
  element._lovelaceResources = [];
  element._dashboardList = [];
  element._chatSettingsTriedAt = Date.now();
  element._promptHistory = [...history];
  const input = element.shadowRoot.getElementById("prompt-input");
  const key = (k, init = {}) => {
    const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
    input.dispatchEvent(ev);
    return ev;
  };
  const caret = (pos) => input.setSelectionRange(pos, pos);
  return { element, hass, input, key, caret };
}

describe("prompt history — recording", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("records a typed prompt and appends it to the session on the server", async () => {
    const { element, hass, input, key } = setup();
    element._activeSessionId = "s1";
    input.value = "turn on the lights";
    key("Enter");
    await element._promptHistorySaving;
    expect(element._promptHistory).toEqual(["turn on the lights"]);
    expect(hass.callApi).toHaveBeenCalledWith("POST", "kyber/history/prompts", { prompt: "turn on the lights", session_id: "s1" });
  });

  it("records slash commands, which never reach the chat history", async () => {
    const { element, input, key } = setup();
    input.value = "/autopilot status";
    key("Enter");
    expect(element._promptHistory).toEqual(["/autopilot status"]);
    expect(element._chatHistory.some((m) => m.content.includes("/autopilot"))).toBe(false);
  });

  it("does not record chip clicks", async () => {
    const { element } = setup();
    element._submitPrompt("Living room");
    expect(element._promptHistory).toEqual([]);
  });

  it("keeps the appends in typing order", async () => {
    const { element, hass, input, key } = setup();
    input.value = "/help";
    key("Enter");
    input.value = "/autopilot status";
    key("Enter");
    await element._promptHistorySaving;
    const sent = hass.callApi.mock.calls
      .filter(([m, p]) => m === "POST" && p === "kyber/history/prompts")
      .map(([, , body]) => body.prompt);
    expect(sent).toEqual(["/help", "/autopilot status"]);
  });
});

describe("prompt history — navigation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("↑ walks back from the newest prompt, ↓ forward and back to the draft", () => {
    const { input, key } = setup(["one", "two", "three"]);
    input.value = "my draft";
    input.setSelectionRange(0, 0);
    key("ArrowUp");
    expect(input.value).toBe("three");
    key("ArrowUp");
    expect(input.value).toBe("two");
    key("ArrowDown");
    expect(input.value).toBe("three");
    key("ArrowDown");
    expect(input.value).toBe("my draft");
  });

  it("stops at the oldest prompt", () => {
    const { input, key } = setup(["one", "two"]);
    key("ArrowUp");
    key("ArrowUp");
    key("ArrowUp");
    expect(input.value).toBe("one");
  });

  it("↑ moves inside multi-line text unless the caret is on the first line", () => {
    const { input, key, caret } = setup(["older"]);
    input.value = "line 1\nline 2";
    caret(input.value.length);
    const ev = key("ArrowUp");
    expect(ev.defaultPrevented).toBe(false);
    expect(input.value).toBe("line 1\nline 2");

    caret(3);
    key("ArrowUp");
    expect(input.value).toBe("older");
  });

  it("↓ moves inside multi-line text unless the caret is on the last line", () => {
    const { input, key, caret } = setup(["multi\nline", "newest"]);
    key("ArrowUp");
    key("ArrowUp");
    expect(input.value).toBe("multi\nline");
    caret(2);
    const ev = key("ArrowDown");
    expect(ev.defaultPrevented).toBe(false);
    caret(input.value.length);
    key("ArrowDown");
    expect(input.value).toBe("newest");
  });

  it("typing ends history browsing", () => {
    const { element, input, key } = setup(["one", "two"]);
    key("ArrowUp");
    input.value = "two edited";
    input.dispatchEvent(new Event("input"));
    expect(element._historyNav).toBe(-1);
  });

  it("leaves the arrow keys to the autocomplete list while it is open", () => {
    const { element, input, key } = setup(["one"]);
    element._acItems = [{ entity_id: "light.kitchen" }, { entity_id: "light.hall" }];
    element._acIndex = 1;
    element._updateAcActive = () => {};
    input.value = "light.";
    key("ArrowUp");
    expect(input.value).toBe("light.");
    expect(element._acIndex).toBe(0);
  });

  it("does nothing without a history", () => {
    const { input, key } = setup([]);
    input.value = "";
    const ev = key("ArrowUp");
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe("prompt history — session", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads the stored prompts of the session with the chat history", async () => {
    const { element } = setup();
    element._hass.callApi = vi.fn((method, path) => {
      if (method === "GET" && path === "kyber/history") {
        return Promise.resolve({ history: [], compacted_summary: "", session_id: "s1", prompts: ["a", "b"] });
      }
      return Promise.resolve({});
    });
    element._promptHistory = [];
    await element._restorePersistedHistory();
    expect(element._promptHistory).toEqual(["a", "b"]);
  });

  it("keeps prompts typed before the stored history arrived", async () => {
    const { element } = setup();
    element._hass.callApi = vi.fn((method, path) => {
      if (method === "GET" && path === "kyber/history") {
        return Promise.resolve({ history: [], session_id: "s1", prompts: ["stored"] });
      }
      return Promise.resolve({});
    });
    element._promptHistory = ["typed early"];
    await element._restorePersistedHistory();
    expect(element._promptHistory).toEqual(["stored", "typed early"]);
  });

  it("starts a new session with an empty prompt history", () => {
    const { element } = setup(["old"]);
    element._enterSession("s2", "Session 2");
    expect(element._promptHistory).toEqual([]);
  });

  it("a slash-help fill keeps the replaced draft reachable with ↑", () => {
    const { element, input, key } = setup();
    input.value = "unsent draft";
    element._showHelp("session");
    const row = element.shadowRoot.querySelector(".kh-row");
    row.click();
    expect(input.value).toBe(`${row.dataset.fill} `);
    input.setSelectionRange(0, 0);
    key("ArrowUp");
    expect(input.value).toBe("unsent draft");
  });
});
