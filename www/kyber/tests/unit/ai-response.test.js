/**
 * Unit tests for AI response rendering in KyberPanel.
 *
 * Covers:
 *   - _appendMessage(text, type) — renders chat bubbles
 *   - _renderTextWithAdornments(text, onChoiceClick) — suggestion chips
 *   - _setStatus / _setEditorStatus — header and editor status chips
 *   - _escapeHTML(s) — HTML escaping (used in thinking bubbles)
 *   - _updateAutopilotBadge() — badge toggle
 */

import { makePanel, makeUnrenderedPanel } from "../helpers.js";

// ---------------------------------------------------------------------------
// _appendMessage
// ---------------------------------------------------------------------------
describe("_appendMessage", () => {
  it("appends a user bubble to chat history", () => {
    const { element } = makePanel();
    element._appendMessage("Hello AI", "user");
    const history = element.shadowRoot.getElementById("chat-history");
    expect(history.textContent).toContain("Hello AI");
  });

  it("appends an assistant bubble to chat history", () => {
    const { element } = makePanel();
    element._appendMessage("Here is my answer.", "assistant");
    const history = element.shadowRoot.getElementById("chat-history");
    expect(history.textContent).toContain("Here is my answer.");
  });

  it("applies 'user' CSS class to user messages", () => {
    const { element } = makePanel();
    element._appendMessage("User says", "user");
    const history = element.shadowRoot.getElementById("chat-history");
    const userBubbles = history.querySelectorAll(".user");
    expect(userBubbles.length).toBeGreaterThan(0);
  });

  it("sets text content (not innerHTML) to prevent XSS", () => {
    const { element } = makePanel();
    element._appendMessage("<script>alert('xss')</script>", "user");
    const history = element.shadowRoot.getElementById("chat-history");
    // The injected script tag should NOT appear as a live element
    expect(history.querySelectorAll("script").length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// _renderTextWithAdornments
// ---------------------------------------------------------------------------
describe("_renderTextWithAdornments", () => {
  it("returns a DocumentFragment", () => {
    const { element } = makePanel();
    const result = element._renderTextWithAdornments("Simple text", () => {});
    expect(result).toBeInstanceOf(DocumentFragment);
  });

  it("renders inline-choice buttons for bold patterns", () => {
    const { element } = makePanel();
    const text = `You could:\n- **Turn on** the lights\n- **Lock the door** now`;
    const frag = element._renderTextWithAdornments(text, () => {});
    // Wrap fragment in a div to enable querySelectorAll
    const container = document.createElement("div");
    container.appendChild(frag);
    const chips = container.querySelectorAll(".inline-choice");
    expect(chips.length).toBeGreaterThan(0);
  });

  it("calls onChoiceClick when inline-choice button is clicked", () => {
    const { element } = makePanel();
    const clicked = vi.fn();
    const frag = element._renderTextWithAdornments("Try **Do something** now", clicked);
    const container = document.createElement("div");
    container.appendChild(frag);
    const btn = container.querySelector(".inline-choice");
    if (btn) {
      btn.click();
      expect(clicked).toHaveBeenCalled();
    }
  });

  it("renders plain text without buttons when no bold markers", () => {
    const { element } = makePanel();
    const frag = element._renderTextWithAdornments("Just a simple statement.", () => {});
    const container = document.createElement("div");
    container.appendChild(frag);
    expect(container.textContent).toContain("Just a simple statement.");
    expect(container.querySelectorAll(".inline-choice").length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// _setStatus
// ---------------------------------------------------------------------------
describe("_setStatus / _setEditorStatus", () => {
  afterEach(() => vi.useRealTimers());

  it("_setStatus writes to the header chip, with the text as tooltip", () => {
    const { element } = makePanel();
    element._setStatus("Saving…");
    const chip = element.shadowRoot.getElementById("header-status");
    expect(chip.textContent).toBe("Saving…");
    expect(chip.title).toBe("Saving…");
    expect(element.shadowRoot.getElementById("editor-status").textContent).toBe("");
  });

  it("_setEditorStatus writes to the editor bar chip", () => {
    const { element } = makePanel();
    element._setEditorStatus("Saved ✓", "success");
    const chip = element.shadowRoot.getElementById("editor-status");
    expect(chip.textContent).toBe("Saved ✓");
    expect(chip.className).toContain("success");
    expect(element.shadowRoot.getElementById("header-status").textContent).toBe("");
  });

  it("drops the previous type class", () => {
    const { element } = makePanel();
    element._setStatus("Error occurred", "error");
    element._setStatus("OK");
    const chip = element.shadowRoot.getElementById("header-status");
    expect(chip.className).not.toContain("error");
    expect(chip.className).toContain("status-chip");
  });

  it("info and success messages fade out after a few seconds", () => {
    vi.useFakeTimers();
    const { element } = makePanel();
    element._setEditorStatus("Saved ✓", "success");
    const chip = element.shadowRoot.getElementById("editor-status");
    vi.advanceTimersByTime(4900);
    expect(chip.textContent).toBe("Saved ✓");
    vi.advanceTimersByTime(600);
    expect(chip.textContent).toBe("");
    expect(chip.className).not.toContain("success");
  });

  it("errors and warnings stay until the next message", () => {
    vi.useFakeTimers();
    const { element } = makePanel();
    element._setStatus("Boom", "error");
    element._setEditorStatus("Draft restored", "warning");
    vi.advanceTimersByTime(60000);
    expect(element.shadowRoot.getElementById("header-status").textContent).toBe("Boom");
    expect(element.shadowRoot.getElementById("editor-status").textContent).toBe("Draft restored");
  });

  it("a new message cancels the pending fade of the previous one", () => {
    vi.useFakeTimers();
    const { element } = makePanel();
    element._setStatus("Loading…");
    vi.advanceTimersByTime(4000);
    element._setStatus("Failed", "error");
    vi.advanceTimersByTime(60000);
    expect(element.shadowRoot.getElementById("header-status").textContent).toBe("Failed");
  });
});

describe("unsaved marker on the Save button", () => {
  it("follows the _dirty flag", () => {
    const { element } = makePanel();
    const btn = element.shadowRoot.getElementById("btn-save");
    expect(btn.classList.contains("dirty")).toBe(false);
    element._dirty = true;
    expect(btn.classList.contains("dirty")).toBe(true);
    expect(element._dirty).toBe(true);
    element._dirty = false;
    expect(btn.classList.contains("dirty")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// _escapeHTML
// ---------------------------------------------------------------------------
describe("_escapeHTML", () => {
  let el;
  beforeEach(() => { el = makeUnrenderedPanel(); });

  it("escapes all five HTML special chars", () => {
    expect(el._escapeHTML("&")).toBe("&amp;");
    expect(el._escapeHTML("<")).toBe("&lt;");
    expect(el._escapeHTML(">")).toBe("&gt;");
    expect(el._escapeHTML('"')).toBe("&quot;");
    expect(el._escapeHTML("'")).toBe("&#39;");
  });

  it("escapes mixed string", () => {
    const result = el._escapeHTML('<a href="x">test</a>');
    expect(result).toBe("&lt;a href=&quot;x&quot;&gt;test&lt;/a&gt;");
  });

  it("leaves plain text unchanged", () => {
    expect(el._escapeHTML("hello world")).toBe("hello world");
  });
});

// ---------------------------------------------------------------------------
// _updateAutopilotBadge
// ---------------------------------------------------------------------------
describe("_updateAutopilotBadge", () => {
  it("adds 'active' class when autopilot is on", () => {
    const { element } = makePanel();
    element._autopilot = true;
    element._updateAutopilotBadge();
    const badge = element.shadowRoot.getElementById("autopilot-badge");
    expect(badge.classList.contains("active")).toBe(true);
  });

  it("removes 'active' class when autopilot is off", () => {
    const { element } = makePanel();
    element._autopilot = false;
    element._updateAutopilotBadge();
    const badge = element.shadowRoot.getElementById("autopilot-badge");
    expect(badge.classList.contains("active")).toBe(false);
  });
});
