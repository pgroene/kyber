/**
 * Integration tests for the prompt queue (prompt-input-mixin.js) and the
 * one-request-at-a-time chat.
 *
 * Covers:
 *   - Enter during a running answer queues the prompt instead of starting a
 *     second request; the prompt is visible as "waiting"
 *   - Queued prompts go out together as one request after the answer, but as
 *     separate bubbles and history entries
 *   - Esc cancels the answer and puts queued prompts back into the input
 *   - ↑ on an empty input takes queued prompts back; × removes one
 *   - After an error, queued prompts return to the input instead of being sent
 *   - Chips send without touching the draft in the input
 *   - A reset or session change drops a late answer and a pending compaction
 */

import { makePanel } from "../helpers.js";

/**
 * fetch mock where every /complete call waits until the test settles it.
 * `pending` holds one {resolve, reject, body} per call, in call order.
 */
function controlledFetch() {
  const pending = [];
  const fetchMock = vi.fn((url, opts = {}) => {
    if (url === "/api/kyber/complete") {
      return new Promise((resolve, reject) => {
        const call = { body: JSON.parse(opts.body), resolve, reject };
        pending.push(call);
        opts.signal?.addEventListener("abort", () => reject(opts.signal.reason));
      });
    }
    return Promise.resolve({ ok: true, text: async () => "", json: async () => ({}) });
  });
  return { fetchMock, pending };
}

const answer = (text) => ({ ok: true, status: 200, text: async () => "", json: async () => ({ response: text }) });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// Panels from setup(). Several tests end with an answer still running; its
// progress poll would go on after the test and, once fetch is unstubbed, log
// poll errors into vitest's torn-down worker. Cancel those answers first.
const panels = [];

afterEach(async () => {
  for (const element of panels.splice(0)) element._cancelChat();
  await flush();
  vi.unstubAllGlobals();
});

function setup() {
  const { fetchMock, pending } = controlledFetch();
  vi.stubGlobal("fetch", fetchMock);
  const { element, hass } = makePanel();
  panels.push(element);
  element._lovelaceResources = [];
  element._dashboardList = [];
  element._chatSettingsTriedAt = Date.now(); // no chat_settings lookup before /complete
  const input = element.shadowRoot.getElementById("prompt-input");
  const type = (text) => { input.value = text; };
  const key = (k, init = {}) => input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  const userBubbles = () => [...element.shadowRoot.querySelectorAll("#chat-history .chat-message.user")].map((m) => m.textContent);
  const queued = () => [...element.shadowRoot.querySelectorAll("#prompt-queue .queued-prompt-text")].map((m) => m.textContent);
  return { element, hass, pending, input, type, key, userBubbles, queued };
}

describe("prompt queue", () => {
  it("queues a prompt sent during a running answer instead of starting a second request", async () => {
    const { element, pending, input, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    expect(pending).toHaveLength(1);

    type("second");
    key("Enter");
    await flush();
    expect(pending).toHaveLength(1);
    expect(input.value).toBe("");
    expect(queued()).toEqual(["second"]);
    expect(element.shadowRoot.getElementById("prompt-queue").hidden).toBe(false);
  });

  it("sends queued prompts as one request after the answer, shown as separate bubbles", async () => {
    const { element, pending, type, key, userBubbles, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    type("second");
    key("Enter");
    type("third");
    key("Enter");

    pending[0].resolve(answer("Answer one"));
    await flush();
    await flush();

    expect(pending).toHaveLength(2);
    expect(pending[1].body.prompt).toBe("second\n\nthird");
    // The model sees the earlier turn as history, not the queued prompts twice
    expect(pending[1].body.history.map((m) => m.content)).toEqual(["first", "Answer one"]);
    expect(userBubbles()).toEqual(["first", "second", "third"]);
    expect(queued()).toEqual([]);
    expect(element._chatHistory.filter((m) => m.role === "user").map((m) => m.content))
      .toEqual(["first", "second", "third"]);
  });

  it("keeps the thinking bubble and cancel of the queued request after the first answer", async () => {
    const { element, pending, type, key } = setup();
    type("first");
    key("Enter");
    await flush();
    type("second");
    key("Enter");
    pending[0].resolve(answer("one"));
    await flush();
    await flush();

    expect(element._chatRequest).not.toBeNull();
    expect(element.shadowRoot.getElementById("kyber-thinking-bubble")).not.toBeNull();
    pending[1].resolve(answer("two"));
    await flush();
    await flush();
    expect(element._chatRequest).toBeNull();
    expect(element.shadowRoot.getElementById("kyber-thinking-bubble")).toBeNull();
  });

  it("Esc cancels the running answer and returns queued prompts to the input", async () => {
    const { element, pending, input, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    type("second");
    key("Enter");
    type("draft");

    key("Escape");
    await flush();
    await flush();

    expect(element._chatRequest).toBeNull();
    expect(pending).toHaveLength(1);
    expect(input.value).toBe("second\ndraft");
    expect(queued()).toEqual([]);
    expect(element.shadowRoot.textContent).toContain("Request cancelled.");
  });

  it("↑ on an empty input takes the queued prompts back for editing", async () => {
    const { pending, input, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    type("second");
    key("Enter");
    type("third");
    key("Enter");

    key("ArrowUp");
    expect(input.value).toBe("second\nthird");
    expect(queued()).toEqual([]);

    pending[0].resolve(answer("one"));
    await flush();
    await flush();
    expect(pending).toHaveLength(1);
  });

  it("× removes a single queued prompt", async () => {
    const { element, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    type("second");
    key("Enter");
    type("third");
    key("Enter");

    element.shadowRoot.querySelectorAll(".queued-prompt-remove")[0].click();
    expect(queued()).toEqual(["third"]);
  });

  it("returns queued prompts to the input after an error instead of sending them", async () => {
    const { pending, input, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    type("second");
    key("Enter");

    pending[0].resolve({ ok: false, status: 500, text: async () => "boom", json: async () => ({}) });
    await flush();
    await flush();

    expect(pending).toHaveLength(1);
    expect(input.value).toBe("second");
    expect(queued()).toEqual([]);
  });

  it("a chip sends its label without touching the draft", async () => {
    const { element, pending, input, type } = setup();
    type("half-written draft");
    element._submitPrompt("Living room");
    await flush();
    expect(pending[0].body.prompt).toBe("Living room");
    expect(input.value).toBe("half-written draft");
  });

  it("a chip clicked during an answer is queued like a typed prompt", async () => {
    const { element, pending, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    element._submitPrompt("Living room");
    expect(queued()).toEqual(["Living room"]);
    expect(pending).toHaveLength(1);
  });

  it("runs a slash command at once even while an answer is running", async () => {
    const { element, pending, type, key, queued } = setup();
    type("first");
    key("Enter");
    await flush();
    type("/autopilot on");
    key("Enter");
    await flush();
    expect(element._autopilot).toBe(true);
    expect(queued()).toEqual([]);
    expect(pending).toHaveLength(1);
  });
});

describe("chat generation", () => {
  it("drops a late answer after the history was cleared", async () => {
    const { element, pending, type, key } = setup();
    type("old question");
    key("Enter");
    await flush();

    await element._clearHistory();
    pending[0].resolve(answer("late answer"));
    await flush();
    await flush();

    expect(element._chatHistory).toEqual([]);
    expect(element.shadowRoot.getElementById("chat-history").textContent).not.toContain("late answer");
    expect(element._chatRequest).toBeNull();
  });

  it("a new request after a cancel is not cut off by the old one's cleanup", async () => {
    const { element, pending, type, key } = setup();
    type("first");
    key("Enter");
    await flush();
    key("Escape");
    await flush();
    type("second");
    key("Enter");
    await flush();

    expect(pending).toHaveLength(2);
    expect(element._chatRequest).not.toBeNull();
    pending[1].resolve(answer("two"));
    await flush();
    await flush();
    expect(element.shadowRoot.getElementById("chat-history").textContent).toContain("two");
  });

  it("drops a compaction that finishes after a reset", async () => {
    let finishSummary;
    vi.stubGlobal("fetch", vi.fn((url) => {
      if (url === "/api/kyber/summarize") {
        return new Promise((resolve) => {
          finishSummary = () => resolve({ ok: true, json: async () => ({ summary: "old chat summary" }) });
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }));
    const { element } = makePanel();
    element._chatHistory = Array.from({ length: element._COMPACT_COUNT_TRIGGER + 2 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: `message ${i}`,
    }));
    const compaction = element._maybeCompact();

    await element._clearHistory();
    finishSummary();
    await compaction;

    expect(element._compactedSummary).toBe("");
    expect(element._chatHistory).toEqual([]);
  });

  it("keeps the messages in the history until the summary is back", async () => {
    let finishSummary;
    vi.stubGlobal("fetch", vi.fn((url) => {
      if (url === "/api/kyber/summarize") {
        return new Promise((resolve) => {
          finishSummary = () => resolve({ ok: true, json: async () => ({ summary: "S" }) });
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }));
    const { element } = makePanel();
    const n = element._COMPACT_COUNT_TRIGGER + 2;
    element._chatHistory = Array.from({ length: n }, (_, i) => ({ role: "user", content: `m${i}` }));
    const compaction = element._maybeCompact();
    expect(element._chatHistory).toHaveLength(n);

    element._chatHistory.push({ role: "user", content: "added meanwhile" });
    finishSummary();
    await compaction;

    expect(element._compactedSummary).toBe("S");
    expect(element._chatHistory[element._chatHistory.length - 1].content).toBe("added meanwhile");
    expect(element._chatHistory.length).toBeLessThan(n);
  });
});
