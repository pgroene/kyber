/**
 * The progress poll of a chat turn ends together with the turn.
 *
 * It used to check a flag only after its 200 ms pause and then log that it had
 * stopped, so it ran on for up to 200 ms after the turn. When a test file ended
 * in that window, the late console call hit vitest's torn-down worker
 * ("Closing rpc while onUserConsoleLog was pending") and failed the run.
 *
 * Covers:
 *   - aborting the signal ends the poll during its pause, without waiting it out
 *   - aborting cancels a poll in flight and logs no poll error for it
 *   - _askAI has stopped the poll by the time it returns
 */

import { makePanel } from "../helpers.js";

const running = () => ({ ok: true, json: async () => ({ events: [], status: "running", next: 0 }) });

describe("progress poll ends with the turn", () => {
  afterEach(() => vi.restoreAllMocks());

  it("stops during its pause as soon as the signal aborts", async () => {
    const { element, hass } = makePanel();
    hass.fetchWithAuth = vi.fn().mockResolvedValue(running());
    const stop = new AbortController();
    const poll = element._pollProgress("req-1", stop.signal);
    await vi.waitFor(() => expect(hass.fetchWithAuth).toHaveBeenCalledTimes(1));

    stop.abort();
    const first = await Promise.race([
      poll.then(() => "stopped"),
      new Promise((resolve) => setTimeout(() => resolve("still pausing"), 100)),
    ]);
    expect(first).toBe("stopped");
    expect(hass.fetchWithAuth).toHaveBeenCalledTimes(1);
  });

  it("cancels a poll in flight without reporting it as an error", async () => {
    const { element, hass } = makePanel();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    hass.fetchWithAuth = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const stop = new AbortController();
    const poll = element._pollProgress("req-2", stop.signal);
    await vi.waitFor(() => expect(hass.fetchWithAuth).toHaveBeenCalledTimes(1));

    stop.abort();
    await poll;
    expect(warn).not.toHaveBeenCalledWith("[kyber] progress poll error", expect.anything());
  });

  it("is over when _askAI returns", async () => {
    // Every request, the turn and its progress polls, gets this answer.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => "", json: async () => ({ response: "Done.", yaml_blocks: [], plan: null }),
    }));
    const debug = vi.spyOn(console, "debug");
    const { element } = makePanel();
    element._lovelaceResources = [];
    element._dashboardList = [];
    element.shadowRoot.getElementById("prompt-input").value = "Hello";

    await element._askAI();
    expect(debug).toHaveBeenCalledWith("[kyber] progress polling stopped after", expect.any(Number), "polls");
    vi.unstubAllGlobals();
  });
});
