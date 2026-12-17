import { vi } from "vitest";
import { fetchWithAuthFor } from "../helpers.js";

function renderPanel(mode = "chat", debugEnabled = false, isAdmin = true) {
  const element = document.createElement("kyber-panel");
  element.panel = { config: { mode } };
  document.body.appendChild(element);

  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ enabled: debugEnabled }),
  });
  vi.stubGlobal("fetch", fetchMock);

  element._loadMemoryCount = vi.fn();
  element._startStatusPolling = vi.fn();
  element._renderDebugTab = vi.fn();

  const hass = {
    auth: { data: { access_token: "test-token" } },
    user: { is_admin: isAdmin },
    states: {},
    panels: {},
    callApi: vi.fn().mockResolvedValue({}),
  };
  hass.fetchWithAuth = fetchWithAuthFor(hass);
  element.hass = hass;

  return { element, fetchMock };
}

describe("debug pane visibility", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the debug pane hidden in chat mode", async () => {
    const { element } = renderPanel("chat");
    await element._applyModeAndDebugFlag();

    const pane = element.shadowRoot.getElementById("debug-pane");
    const chat = element.shadowRoot.querySelector(".chat-pane");

    expect(pane.hasAttribute("hidden")).toBe(true);
    expect(pane.classList.contains("debug-pane--standalone")).toBe(false);
    expect(chat.style.display).toBe("");
  });

  it("resets a stale open debug pane when applying chat mode", async () => {
    const { element } = renderPanel("chat");
    const pane = element.shadowRoot.getElementById("debug-pane");
    const chat = element.shadowRoot.querySelector(".chat-pane");
    const closeBtn = element.shadowRoot.getElementById("btn-debug-close");

    pane.removeAttribute("hidden");
    pane.classList.add("debug-pane--standalone");
    chat.classList.add("debug-standalone");
    closeBtn.style.display = "none";

    await element._applyModeAndDebugFlag();

    expect(pane.hasAttribute("hidden")).toBe(true);
    expect(pane.classList.contains("debug-pane--standalone")).toBe(false);
    expect(chat.classList.contains("debug-standalone")).toBe(false);
    expect(chat.style.display).toBe("");
    expect(closeBtn.style.display).toBe("");
  });

  it("shows the debug pane in debug mode", async () => {
    const { element } = renderPanel("debug", true);
    await element._applyModeAndDebugFlag();

    const pane = element.shadowRoot.getElementById("debug-pane");
    const chat = element.shadowRoot.querySelector(".chat-pane");
    const closeBtn = element.shadowRoot.getElementById("btn-debug-close");

    expect(pane.hasAttribute("hidden")).toBe(false);
    expect(pane.classList.contains("debug-pane--standalone")).toBe(false);
    expect(chat.classList.contains("debug-standalone")).toBe(true);
    expect(chat.style.display).not.toBe("none");
    expect(closeBtn.style.display).toBe("none");
  });

  it("hides debug controls for non-admin users", async () => {
    const { element, fetchMock } = renderPanel("chat", true, false);
    await element._applyModeAndDebugFlag();

    const pane = element.shadowRoot.getElementById("debug-pane");
    const btnDebug = element.shadowRoot.getElementById("btn-debug");

    expect(btnDebug.style.display).toBe("none");
    expect(pane.hasAttribute("hidden")).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/kyber/debug/mode")).toBe(false);
    expect(element._renderDebugTab).not.toHaveBeenCalled();
  });

  it("applies debug mode when panel config arrives after first render", async () => {
    const element = document.createElement("kyber-panel");
    document.body.appendChild(element);

    element._loadMemoryCount = vi.fn();
    element._startStatusPolling = vi.fn();
    element._renderDebugTab = vi.fn();

    const hass = {
      auth: { data: { access_token: "test-token" } },
      user: { is_admin: true },
      states: {},
      panels: {},
      callApi: vi.fn().mockResolvedValue({ enabled: true }),
    };
    hass.fetchWithAuth = fetchWithAuthFor(hass);
    element.hass = hass;

    element.panel = { config: { mode: "debug" } };
    await new Promise((resolve) => setTimeout(resolve, 0));

    const pane = element.shadowRoot.getElementById("debug-pane");
    const chat = element.shadowRoot.querySelector(".chat-pane");

    expect(pane.hasAttribute("hidden")).toBe(false);
    expect(chat.classList.contains("debug-standalone")).toBe(true);
  });
});

describe("memory popover 'view all' link", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the embedded debug pane on the memory tab without leaving the panel", async () => {
    const { element } = renderPanel("chat");
    await element._applyModeAndDebugFlag();
    const pushState = vi.spyOn(window.history, "pushState");

    const shadow = element.shadowRoot;
    shadow.querySelector('.debug-tab[data-debug-tab="last_turn"]').click();
    shadow.getElementById("btn-memory-view-all").click();

    expect(pushState).not.toHaveBeenCalled();
    expect(shadow.getElementById("debug-pane").hasAttribute("hidden")).toBe(false);
    expect(shadow.getElementById("memory-popover").hasAttribute("hidden")).toBe(true);
    expect(element._renderDebugTab).toHaveBeenLastCalledWith("memory");
    const active = [...shadow.querySelectorAll(".debug-tab.active")].map((b) => b.dataset.debugTab);
    expect(active).toEqual(["memory"]);
    pushState.mockRestore();
  });

  it("hides the link for non-admin users, who have no debug pane", async () => {
    const { element } = renderPanel("chat", false, false);
    await element._applyModeAndDebugFlag();

    expect(element.shadowRoot.getElementById("btn-memory-view-all").style.display).toBe("none");
  });
});
