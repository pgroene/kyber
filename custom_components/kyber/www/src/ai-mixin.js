// Fallback until /api/kyber/chat_settings answers — keep in sync with DEFAULT_CHAT_TIMEOUT in const.py
export const DEFAULT_CHAT_TIMEOUT_SEC = 180;
// Re-read /api/kyber/chat_settings before a request when the last attempt is older than this
export const CHAT_SETTINGS_MAX_AGE_MS = 30_000;
// A long chat reply is streamed with status 200; this key carries its real status
// (STREAMED_STATUS_KEY in http_api.py)
export const STREAMED_STATUS_KEY = "_http_status";
const CHAT_ERROR_MAX_CHARS = 250;

/** Wait `ms`, or less if `signal` aborts first; leaves no timer behind. */
function _pauseUnlessStopped(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

// Markdown tables (GFM): a row starts and ends with "|", the second line separates the header.
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;
// A table squeezed into one line: header, "| |", separator, "| |", rows …
const INLINE_TABLE_RE = /^\s*\|.*\|\s+\|\s*:?-{3,}/;
// A list item that is only a short bold text: an option the user can pick
const CHOICE_ITEM_RE = /^\*\*[^*\n]{1,40}\*\*[.:!?]?$/;

/** The cells of a table row, without the outer pipes. */
export function tableCells(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

/** One line holding a whole table becomes one line per row; any other line stays as it is. */
export function splitInlineTable(line) {
  if (!INLINE_TABLE_RE.test(line)) return [line];
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/\|\s+\|/).map((r) => `| ${r.trim()} |`);
}

/** A chat request that failed with an HTTP status; `body` is the response text. */
export class ChatHttpError extends Error {
  constructor(status, body) {
    super(`${status}: ${body}`);
    this.name = "ChatHttpError";
    this.status = status;
    this.body = body;
  }
}

/**
 * The readable part of a failed chat response. Kyber answers with JSON
 * (`message`); a proxy in front of HA answers with its own HTML page, of which
 * only the title is worth showing. `fromKyber` tells the two apart.
 */
export function chatErrorDetail(body) {
  const text = String(body ?? "").trim();
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.message === "string" && parsed.message) {
      const msg = parsed.message.replace(/^AI provider error:\s*/i, "").replace(/^Internal error:\s*/i, "");
      return { text: msg || parsed.message, fromKyber: true };
    }
  } catch { /* not JSON */ }
  if (/^<(!doctype|html|head|body)\b/i.test(text)) {
    const heading = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    // "504 Gateway Time-out" → "Gateway Time-out"; the status is shown separately
    const title = (heading?.[1] || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().replace(/^\d{3}\s*/, "");
    return { text: title, fromKyber: false };
  }
  return { text, fromKyber: false };
}

/** The chat bubble text for a failed request (anything but a cancel). */
export function chatErrorMessage(err, t) {
  let detail;
  if (err instanceof ChatHttpError) {
    const parsed = chatErrorDetail(err.body);
    if (!parsed.fromKyber) {
      // A proxy gave up waiting for HA; Kyber itself never answers 504
      if (err.status === 504) return t("ai_proxy_timeout");
      const short = parsed.text.length > CHAT_ERROR_MAX_CHARS ? "" : parsed.text;
      return t("ai_error_msg", { msg: short ? `HTTP ${err.status} (${short})` : `HTTP ${err.status}` });
    }
    detail = parsed.text;
  } else {
    detail = err?.message || "";
  }
  if (detail.length > CHAT_ERROR_MAX_CHARS) detail = detail.slice(0, CHAT_ERROR_MAX_CHARS) + "…";
  if (/429|rate.?limit|too.?many.?request|⏳/i.test(detail)) return t("ai_azure_rate_limit");
  return t("ai_error_msg", { msg: detail });
}

export const AIMixin = (Base) => class extends Base {
  async _downloadDebugBundle(requestId, btn) {
    const t = this._t || ((k) => k);
    const orig = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = t("ai_bundle_packing"); }
    try {
      const resp = await this._hass.fetchWithAuth(`/api/kyber/debug/bundle?request_id=${encodeURIComponent(requestId)}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kyber-debug-${requestId}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (btn) btn.textContent = t("ai_bundle_downloaded");
      setTimeout(() => { if (btn) { btn.textContent = orig; btn.disabled = false; } }, 1500);
    } catch (err) {
      if (btn) { btn.textContent = `⚠ ${err.message}`; btn.disabled = false; }
    }
  }

        async _openBugReportFlow(requestId, btn) {
          const t = this._t || ((k) => k);
          const shadow = this.shadowRoot;

          // Build and mount the overlay
          const overlay = document.createElement("div");
          overlay.className = "bug-report-overlay";
          overlay.innerHTML = `
            <div class="bug-report-dialog" id="br-dialog">
              <h3>${t("ai_br_create_title")}</h3>
              <label>${t("ai_br_asked_label")}
                <textarea id="br-asked" rows="2" placeholder="${this._escapeAttr(t("ai_br_asked_placeholder"))}"></textarea>
              </label>
              <label>${t("ai_br_expected_label")}
                <textarea id="br-expected" rows="2" placeholder="${this._escapeAttr(t("ai_br_expected_placeholder"))}"></textarea>
              </label>
              <label>${t("ai_br_happened_label")}
                <textarea id="br-happened" rows="3" placeholder="${this._escapeAttr(t("ai_br_happened_placeholder"))}"></textarea>
              </label>
              <div class="bug-report-bundle-name">${t("ai_br_bundle_label")} <code>${this._escapeHtml(`kyber-debug-${requestId}.zip`)}</code></div>
              <label class="bug-report-checkbox">
                <input type="checkbox" id="br-include-bundle">
                ${t("ai_br_include_bundle")}
              </label>
              <div class="bug-report-actions">
                <button class="bug-report-btn-cancel" id="br-cancel">${t("cmd_cancel")}</button>
                <button class="bug-report-btn-submit" id="br-submit">${t("ai_br_generate")}</button>
              </div>
            </div>`;
          shadow.appendChild(overlay);

          const close = () => overlay.remove();
          overlay.querySelector("#br-cancel").addEventListener("click", close);
          overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

          overlay.querySelector("#br-submit").addEventListener("click", async () => {
            const asked = overlay.querySelector("#br-asked").value.trim();
            const expected = overlay.querySelector("#br-expected").value.trim();
            const happened = overlay.querySelector("#br-happened").value.trim();
            const includeBundle = overlay.querySelector("#br-include-bundle").checked;

            if (!asked && !happened) {
              overlay.querySelector("#br-happened").focus();
              return;
            }

            // Step 2: spinner
            const dlg = overlay.querySelector("#br-dialog");
            dlg.innerHTML = `<div class="bug-report-spinner">${t("ai_br_generating")}</div>`;

            let data;
            try {
              const resp = await this._hass.fetchWithAuth("/api/kyber/debug/bug-report", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  request_id: requestId,
                  what_asked: asked,
                  what_expected: expected,
                  what_happened: happened,
                  include_bundle: includeBundle,
                  bundle_name: `kyber-debug-${requestId}.zip`,
                }),
              });
              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
              data = await resp.json();
            } catch (err) {
              dlg.innerHTML = `<h3>${t("ai_br_title")}</h3><p style="color:var(--error-color,#f44)">${t("ai_br_failed", { msg: this._escapeHtml(err.message) })}</p><div class="bug-report-actions"><button class="bug-report-btn-cancel" id="br-cancel2">${t("ai_close")}</button></div>`;
              dlg.querySelector("#br-cancel2").addEventListener("click", close);
              return;
            }

            // Step 3: review
            const similar = (data.similar_issues || []);
            const similarHtml = similar.length
              ? `<div class="bug-report-similar"><strong>${t("ai_br_similar")}</strong><ul style="margin:4px 0 0;padding-left:18px">${similar.map(i => `<li><a href="${this._escapeAttr(i.url)}" target="_blank">#${i.number} ${this._escapeHtml(i.title)}</a> [${i.state}]</li>`).join("")}</ul></div>`
              : "";
            const noBundleNote = data.bundle_available === false
              ? `<div class="bug-report-bundle-name" style="color:var(--warning-color,#f90)">${t("ai_br_no_bundle")}</div>`
              : `<div class="bug-report-bundle-name" style="color:var(--success-color,#4caf50)">${t("ai_br_attach_bundle", { file: `<code>${this._escapeHtml(`kyber-debug-${requestId}.zip`)}</code>` })}</div>`;

            const encodedTitle = encodeURIComponent(data.title || "");
            const encodedBody = encodeURIComponent(data.body || "");
            const ghUrl = `https://github.com/pgroene/kyber/issues/new?title=${encodedTitle}&body=${encodedBody}`;

            dlg.innerHTML = `
              <h3>${t("ai_br_review_title")}</h3>
              ${noBundleNote}
              ${similarHtml}
              <label class="bug-report-result-title">${t("ai_br_title_label")}
                <input type="text" id="br-title" value="${this._escapeAttr(data.title || "")}">
              </label>
              <label>${t("ai_br_body_label")}
                <textarea id="br-body" rows="12">${this._escapeHtml(data.body || "")}</textarea>
              </label>
              <div class="bug-report-actions">
                <button class="bug-report-btn-cancel" id="br-close">${t("ai_close")}</button>
                <button class="bug-report-btn-submit" id="br-download">${t("ai_br_download_bundle")}</button>
                <button class="bug-report-btn-submit" id="br-copy">${t("ai_br_copy")}</button>
                <button class="bug-report-btn-submit" id="br-open-gh">${t("ai_br_open_github")}</button>
              </div>`;

            dlg.querySelector("#br-close").addEventListener("click", close);
            dlg.querySelector("#br-download")?.addEventListener("click", () => {
              this._downloadDebugBundle(requestId, dlg.querySelector("#br-download"));
            });
            dlg.querySelector("#br-copy").addEventListener("click", () => {
              const title = dlg.querySelector("#br-title").value;
              const body = dlg.querySelector("#br-body").value;
              const bugText = `## ${title}\n\n${body}`;
              const btn2 = dlg.querySelector("#br-copy");
              const doCopy3 = navigator.clipboard?.writeText
                ? navigator.clipboard.writeText(bugText)
                : new Promise((resolve, reject) => {
                    try {
                      const ta = document.createElement("textarea");
                      ta.value = bugText;
                      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
                      document.body.appendChild(ta);
                      ta.focus(); ta.select();
                      document.execCommand("copy");
                      document.body.removeChild(ta);
                      resolve();
                    } catch (e) { reject(e); }
                  });
              doCopy3.then(() => {
                btn2.textContent = t("ai_br_copied");
                setTimeout(() => { btn2.textContent = t("ai_br_copy"); }, 2000);
              }).catch(() => {
                btn2.textContent = t("ai_br_copy_failed");
                setTimeout(() => { btn2.textContent = t("ai_br_copy"); }, 2000);
              });
            });
            dlg.querySelector("#br-open-gh").addEventListener("click", () => {
              const t = encodeURIComponent(dlg.querySelector("#br-title").value);
              const b = encodeURIComponent(dlg.querySelector("#br-body").value);
              window.open(`https://github.com/pgroene/kyber/issues/new?title=${t}&body=${b}`, "_blank");
            });
          });
        }

  async _submitTurnFeedback(rating, knowledgeIds, btnsRoot) {
    const t = this._t || ((k) => k);
    const status = btnsRoot.querySelector(".tf-status");
    btnsRoot.querySelectorAll(".tf-btn-rate").forEach((b) => (b.disabled = true));
    try {
      const resp = await this._hass.fetchWithAuth("/api/kyber/knowledge/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating, knowledge_ids: knowledgeIds || [], auto: false }),
      });
      const data = await resp.json();
      if (status) {
        status.textContent = rating >= 4
          ? t("ai_fb_boosted", { n: data.count || 0 })
          : t("ai_fb_flagged", { n: data.count || 0 });
        status.classList.add(rating >= 4 ? "ok" : "flag");
      }
      // Refresh the picked-knowledge list so stars/needs_review badges update
      setTimeout(() => this._renderDebugTab("last_turn"), 600);
    } catch (err) {
      if (status) status.textContent = t("ai_fb_failed", { msg: err.message });
    }
  }

  /**
   * Run a slash command that the panel handles itself (no chat request).
   * Returns a promise when `prompt` was such a command, otherwise null.
   */
  _runSlashCommand(prompt) {
    const t = this._t || ((k) => k);
    const slashMatch = prompt.match(/^\/(\w+)(?:\s+(.*))?$/i);
    if (!slashMatch) return null;
    const cmd = slashMatch[1].toLowerCase();
    const argStr = (slashMatch[2] || "").trim();
    if (cmd === "autopilot") {
      const arg = argStr.toLowerCase();
      if (arg === "help") {
        this._showHelp("autopilot");
      } else if (arg === "on") {
        this._autopilot = true;
        this._updateAutopilotBadge();
        this._appendMessage(t("ai_autopilot_on"), "assistant");
      } else if (arg === "off") {
        this._autopilot = false;
        this._updateAutopilotBadge();
        this._appendMessage(t("ai_autopilot_off"), "assistant");
      } else {
        this._appendMessage(t("ai_autopilot_status", { state: this._autopilot ? t("ai_autopilot_state_on") : t("ai_autopilot_state_off") }), "assistant");
      }
      return Promise.resolve();
    }
    if (cmd === "reset") {
      if (argStr.toLowerCase() === "help") {
        this._showHelp("reset");
        return Promise.resolve();
      }
      this._buildCommandCard({
        icon: "🗑",
        title: t("ai_reset_title"),
        detail: t("ai_reset_detail"),
        danger: true,
        onConfirm: async () => {
          await this._clearHistory();
        },
      });
      return Promise.resolve();
    }
    if (cmd === "help") {
      this._showHelp(argStr.trim());
      return Promise.resolve();
    }
    if (cmd === "knowledge" || cmd === "memory") {
      return Promise.resolve(this._handleKnowledgeCommand(argStr.trim()));
    }
    if (cmd === "session") {
      if (argStr.toLowerCase() === "help") {
        this._showHelp("session");
        return Promise.resolve();
      }
      return Promise.resolve(this._handleSessionCommand(argStr.trim()));
    }
    if (["dashboard", "automation", "script", "blueprint", "area", "update"].includes(cmd)) {
      return Promise.resolve(this._handleSlashCommand(cmd, argStr));
    }
    return null;
  }

  /**
   * Send prompts to the AI as one turn. Each prompt gets its own bubble and
   * history entry; the model gets them joined. Only one request runs at a time
   * (prompt-input-mixin.js queues the rest), and its abort controller and
   * timeout belong to it alone.
   */
  async _sendChat(prompts) {
    const t = this._t || ((k) => k);
    const prompt = prompts.join("\n\n");
    const req = { abort: new AbortController(), gen: this._chatGen };
    this._chatRequest = req;
    // A reset or session change during an await: the request belongs to a chat that is gone
    const stale = () => req.gen !== this._chatGen;

    // A closed editor keeps its last text; sending it would tell the model
    // the editor is still open.
    const editorOpen = !!this._editor
      && !!this.shadowRoot.getElementById("editor-container")?.classList.contains("open");
    const yamlText = editorOpen ? this._editor.state.doc.toString() : "";

    // Capture the current editor selection (if any non-empty text is selected)
    let editorSelection = null;
    if (editorOpen) {
      const sel = this._editor.state.selection.main;
      if (sel.from !== sel.to) {
        const selectedText = this._editor.state.sliceDoc(sel.from, sel.to);
        if (selectedText.trim()) {
          const doc = this._editor.state.doc;
          const fromLine = doc.lineAt(sel.from).number;
          const toLine = doc.lineAt(sel.to).number;
          editorSelection = { text: selectedText, from_line: fromLine, to_line: toLine };
        }
      }
    }

    this._lastPrompts = prompts; // save for retry
    // The model sees everything before this turn; the turn itself goes as `prompt`
    const priorHistory = this._chatHistory.slice();
    for (const p of prompts) {
      this._addChatHistory("user", p);
      this._appendMessage(p, "user");
    }
    // The chat shows the turn itself; only drop a stale message from the last one
    this._setStatus("");
    this._showThinking();
    const requestId = (crypto.randomUUID && crypto.randomUUID()) || (Date.now() + "-" + Math.random().toString(36).slice(2));

    // The progress poll lives exactly as long as the request: aborting this
    // ends it at once, also mid-request or mid-pause (the finally block does).
    const pollStop = new AbortController();
    let chatTimeoutId = null;
    let answered = false;

    try {
      // Configurable timeout (Kyber options → "Chat timeout").
      // Re-read it when stale so a changed option applies to this request, not the next one.
      if (Date.now() - (this._chatSettingsTriedAt || 0) > CHAT_SETTINGS_MAX_AGE_MS) {
        await this._loadChatSettings();
      }
      const timeoutSec = this._chatTimeoutSec || DEFAULT_CHAT_TIMEOUT_SEC;
      chatTimeoutId = setTimeout(() => {
        req.abort.abort(new Error(t("ai_request_timeout", { sec: timeoutSec })));
      }, timeoutSec * 1000);
      if (stale()) return;

      // Build dashboard list from hass.panels (always available, no API call needed)
      if (this._dashboardList === null) {
        const panels = this._hass.panels || {};
        this._dashboardList = Object.values(panels)
          .filter((p) => p.component_name === "lovelace" && p.url_path
            && p.url_path !== "kyber" && p.url_path !== "lovelace")
          .map((p) => ({
            title: p.title || p.url_path,
            url_path: p.url_path,
            mode: "storage",
          }));
      }

      // Fetch custom Lovelace resources (custom cards) once per session
      if (this._lovelaceResources === undefined) {
        this._lovelaceResources = [];
        try {
          const resResp = await this._hass.fetchWithAuth("/api/lovelace/resources");
          if (resResp.ok) {
            const resources = await resResp.json();
            // Extract custom card names from JS resource URLs
            // e.g. /hacsfiles/lovelace-mushroom/mushroom.js → mushroom cards
            this._lovelaceResources = (resources || [])
              .filter((r) => r.type === "module" && r.url)
              .map((r) => r.url);
          }
        } catch (_) { /* non-fatal */ }
      }

      const resp_promise = this._hass.fetchWithAuth("/api/kyber/complete", {
        method: "POST",
        signal: req.abort.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          yaml: yamlText,
          prompt,
          editor_mode: this._editorMode,
          editor_id: this._currentAutomationId || null,
          editor_title: this._editorTitle || null,
          editor_selection: editorSelection,
          dashboards: this._dashboardList,
          lovelace_resources: this._lovelaceResources || [],
          request_id: requestId,
          // Every message before this turn that is not compacted yet; the
          // backend fits them into the model's window, oldest dropped first.
          // Only role/content reach the prompt; meta (cards, undo ids) stays local.
          history: priorHistory.map(({ role, content }) => ({ role, content })),
          compacted_summary: this._compactedSummary,
          compacted_changes: this._compactedChanges,
        }),
      });

      // Poll progress while the main request is in flight
      this._pollProgress(requestId, pollStop.signal).catch((err) => {
        console.error("[kyber] poll progress crashed", err);
      });
      console.debug("[kyber] started progress polling for", requestId);

      const resp = await resp_promise;
      pollStop.abort();
      if (stale()) return;

      if (resp.status === 429) {
        let retryAfter = 0;
        try {
          const limited = await resp.json();
          retryAfter = Number(limited?.retry_after || 0);
        } catch (_) { /* keep default */ }
        if (stale()) return;
        this._hideThinking();
        // An error bubble, so it carries the retry button for the lost prompt
        this._appendMessage(t("ai_rate_limited_wait", { sec: retryAfter || 0 }), "error");
        this._setStatus(t("ai_rate_limited"), "error");
        return;
      }

      if (!resp.ok) throw new ChatHttpError(resp.status, await resp.text());

      // A long turn arrives as 200 plus spaces; a failure then names its status inside
      const data = await resp.json();
      if (data && data[STREAMED_STATUS_KEY]) {
        const { [STREAMED_STATUS_KEY]: status, ...body } = data;
        throw new ChatHttpError(status, JSON.stringify(body));
      }
      if (stale()) return;
      answered = true;
      this._hideThinking();
      this._clearWarningBanner(); // dismiss any prior "AI unavailable" banner on success
      this._updateTokenBadgeFromUsage?.(data.token_usage || this._tokenUsage);
      // Store the assistant's text reply in history, together with the cards
      // it renders (meta.render), so a page reload rebuilds them.
      const textOnly = data.response
        .replace(/```yaml[\s\S]*?```/gi, "")
        .replace(/```plan[\s\S]*?```/gi, "")
        .trim();
      const render = this._buildRenderMeta(data);
      // A reply that is only a card still needs a text line to be persisted
      const historyText = textOnly || (render ? (data.clarify?.question || data.plan?.summary || "") : "");
      const historyEntry = historyText
        ? this._addChatHistory("assistant", historyText, render ? { render } : null)
        : null;
      this._appendAIResponse(data.response, data.yaml_blocks || [], data.plan || null, data.learned_fact || null, data.clarify || null, data.knowledge_used || [], { historyEntry });

      // Show "Onthouden" chips for newly saved search aliases
      if (data.aliases_saved && data.aliases_saved.length > 0) {
        const historyEl = this.shadowRoot.getElementById("chat-history");
        data.aliases_saved.forEach((alias) => {
          const chip = document.createElement("div");
          chip.className = "chat-alias-learned";
          chip.textContent = t("ai_alias_remembered", { alias });
          historyEl.appendChild(chip);
        });
        historyEl.scrollTop = historyEl.scrollHeight;
      }

      // Render area assignment suggestions / reports
      if (data.area_suggestions && data.area_suggestions.length > 0) {
        for (const suggestion of data.area_suggestions) {
          this._renderAreaSuggestionChip(suggestion);
        }
      }

      // Per-turn metadata is captured for the Debug tab ("Last turn") instead
      // of being attached to the chat message. The chat panel stays clean;
      // all feedback / debug-bundle UI lives in /kyber-debug.
      this._lastTurnMeta = {
        request_id: data.request_id || null,
        knowledge_used: data.knowledge_used || [],
        auto_rating: data.auto_rating || null,
        ts: Date.now(),
      };
      // Update memory badge: pulse if knowledge was recalled; increment if new fact learned
      {
        const recalledCount = (data.knowledge_used || []).length;
        const newFactLearned = !!data.learned_fact;
        const newCount = newFactLearned ? (this._memoryCount || 0) + 1 : this._memoryCount;
        if (recalledCount > 0 || newFactLearned) {
          this._updateMemoryBadge(newCount, recalledCount);
        }
      }
      // Auto-refresh debug 'Last turn' pane if it is currently open
      const debugPane = this.shadowRoot.getElementById("debug-pane");
      if (debugPane && !debugPane.hasAttribute("hidden") && this._debugTab === "last_turn") {
        this._renderDebugTab("last_turn");
      }

      // Show tool call feedback pills above the response
      if (data.tool_log && data.tool_log.length > 0) {
        this._showToolLog(data.tool_log);
      }

      // Update context badge with live entity/automation counts
      if (data.context_stats) {
        this._updateContextBadge(data.context_stats);
      }

      // Compact overflow messages in the background
      this._maybeCompact();
    } catch (err) {
      if (stale()) return;
      this._hideThinking();
      let msg;
      if (req.abort.signal.aborted) {
        // A long turn streams: an abort while its body is read surfaces as the browser's
        // generic "The operation was aborted.", so the reason comes from the signal.
        msg = req.abort.signal.reason?.message || t("ai_request_cancelled");
      } else if (err.name === "AbortError") {
        msg = err.message || t("ai_request_cancelled");
      } else {
        msg = chatErrorMessage(err, t);
      }
      // "AI Task entity not found" → show persistent banner instead of chat bubble
      if (/AI Task entity.*not found/i.test(msg) || (/503/.test(err.message || "") && /ai_task/i.test(err.message || ""))) {
        const entityId = ((err.message || "").match(/ai_task\.\S+/) || [])[0] || t("ai_task_entity_fallback");
        this._showWarningBanner(t("ai_task_unavailable", { entity: entityId }));
      } else {
        this._appendMessage(msg, "error");
      }
      this._setStatus(msg, "error");
    } finally {
      pollStop.abort(); // always stop the progress poll, even on error/abort
      clearTimeout(chatTimeoutId);
      if (this._chatRequest === req) this._chatRequest = null;
      if (!stale()) {
        // Prompts typed meanwhile follow an answer; after an error or a cancel
        // they go back to the input, so the user decides whether to send them.
        if (answered) this._drainPromptQueue();
        else this._unqueuePrompts();
      }
      // Pick up option changes without a page reload (used by the next request)
      this._loadChatSettings();
    }
  }

  /** Fetch chat settings (timeout) from the backend; keeps the last known value on failure. */
  async _loadChatSettings() {
    try {
      const token = this._hass?.auth?.data?.access_token;
      if (!token) return;
      this._chatSettingsTriedAt = Date.now();
      const resp = await this._hass.fetchWithAuth("/api/kyber/chat_settings", {
        // never hold up a chat request for long because of this lookup
        signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(3000) : undefined,
      });
      if (!resp?.ok) return;
      const data = await resp.json();
      const sec = Number(data?.chat_timeout);
      if (Number.isFinite(sec) && sec > 0) this._chatTimeoutSec = sec;
    } catch { /* non-fatal — keep previous / default timeout */ }
  }

  _showWarningBanner(message) {
    const banner = this.shadowRoot?.getElementById("warning-banner");
    const text = this.shadowRoot?.getElementById("warning-banner-text");
    if (!banner || !text) return;
    text.textContent = message;
    banner.style.display = "flex";
  }

  _clearWarningBanner() {
    const banner = this.shadowRoot?.getElementById("warning-banner");
    if (banner) banner.style.display = "none";
  }

  // Render text with **bold** words as inline clickable adornment buttons.
  // onChoiceClick receives the label text when a button is clicked.
  _domainIcon(domain) {
    const icons = {
      media_player: "📺", light: "💡", switch: "🔌", sensor: "📊",
      binary_sensor: "⬤", climate: "🌡️", cover: "🪟", script: "⚡",
      automation: "🤖", scene: "🎭", button: "🔘", input_boolean: "🔘",
      lock: "🔒", camera: "📷", fan: "🌀", vacuum: "🤖", person: "👤",
      weather: "🌤️", number: "🔢", select: "📋", remote: "🎮",
      alarm_control_panel: "🚨", input_select: "📋", input_number: "🔢",
      counter: "🔢", timer: "⏱️", zone: "📍", group: "👥",
    };
    return icons[domain] || "🔧";
  }

  _stateClass(stateVal) {
    if (!stateVal) return "";
    if (["on","home","open","playing","unlocked","heating","cooling"].includes(stateVal)) return "state-on";
    if (["off","away","closed","idle","locked","unavailable"].includes(stateVal)) return "state-off";
    if (stateVal === "unavailable") return "state-unavailable";
    return "";
  }

  // Display a state the way HA's own UI does (display precision, unit, translated
  // states); the raw state stays the fallback for a hass object without the formatter.
  _formatEntityState(stateObj) {
    if (!stateObj) return "";
    if (typeof this._hass?.formatEntityState === "function") {
      try {
        return this._hass.formatEntityState(stateObj);
      } catch { /* fall back to the raw state */ }
    }
    return stateObj.state || "";
  }

  _entityChip(entityId) {
    const t = this._t || ((k) => k);
    const state = this._hass?.states?.[entityId];
    const domain = entityId.split(".")[0];
    const icon = this._domainIcon(domain);
    const name = state?.attributes?.friendly_name || entityId;
    const stateVal = this._formatEntityState(state);
    const stateClass = this._stateClass(state?.state || "");
    const domainClass = `domain-${domain.replace(/_/g, "-")}`;
    const missingClass = state ? "" : "entity-chip-missing";
    const span = document.createElement("span");
    span.className = `entity-chip ${stateClass} ${domainClass} ${missingClass}`.trim();
    span.dataset.entityId = entityId;
    span.title = state ? `${name}\n${entityId}` : t("ai_entity_not_found_in_ha", { entity: entityId });
    span.style.cursor = "pointer";
    span.innerHTML = `<span class="entity-chip-icon">${icon}</span><span class="entity-chip-name">${this._escapeHTML(name)}</span>${stateVal ? `<span class="entity-chip-state">${this._escapeHTML(stateVal)}</span>` : ""}${!state ? `<span class="entity-chip-warn" title="${this._escapeAttr(t("ai_entity_not_found"))}">?</span>` : ""}`;
    span.addEventListener("click", () => {
      if ((domain === "automation" || domain === "script") && this._openEditor) {
        this._openEditor(entityId);
      } else {
        this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId } }));
      }
    });
    return span;
  }

  // Called on every hass update — refreshes state/name on all live entity chips in chat
  _refreshEntityChips() {
    if (!this._hass?.states) return;
    this.shadowRoot?.querySelectorAll(".entity-chip[data-entity-id]").forEach((chip) => {
      const entityId = chip.dataset.entityId;
      const state = this._hass.states[entityId];
      if (!state) return;
      const stateVal = this._formatEntityState(state);
      const name = state.attributes?.friendly_name || entityId;
      const nameSpan = chip.querySelector(".entity-chip-name");
      const stateSpan = chip.querySelector(".entity-chip-state");
      if (nameSpan) nameSpan.textContent = name;
      if (stateSpan) {
        stateSpan.textContent = stateVal;
      } else if (stateVal) {
        const s = document.createElement("span");
        s.className = "entity-chip-state";
        s.textContent = stateVal;
        chip.appendChild(s);
      }
      // Refresh state class
      chip.classList.remove("state-on", "state-off", "state-unavailable");
      const sc = this._stateClass(state.state);
      if (sc) chip.classList.add(sc);
      // Entity is now known — remove missing indicator if present
      if (chip.classList.contains("entity-chip-missing")) {
        chip.classList.remove("entity-chip-missing");
        chip.title = entityId;
        chip.querySelector(".entity-chip-warn")?.remove();
      }
    });
  }

  _injectEntityChips(container) {
    // Walk the rendered HTML and replace entity IDs with live chips.
    //
    // Pass 1 — inline <code> elements: markdown converts `entity.id` to
    //   <code>entity.id</code>. Backtick chars are gone by the time we run,
    //   so we match <code> elements whose full text is a valid entity ID.
    //   These are always chipped (even if unknown), mirroring backtick intent.
    //   Block-level code (<pre><code>) is skipped to preserve code examples.
    //
    // Pass 2 — raw backtick text nodes: catches any `entity.id` that the
    //   markdown parser left as literal text (rare). Always chipped.
    //
    // Pass 3 — bare entity IDs in plain text: only chipped when the entity
    //   actually exists in hass.states, to avoid false positives.

    const ENTITY_RE = /^[a-z_]+\.[a-z0-9_-]+$/;
    const BACKTICK_RE = /`([a-z_]+\.[a-z0-9_-]+)`/g;
    const BARE_RE = /\b([a-z_]+\.[a-z0-9_-]+)\b/g;
    const BLOCK_SKIP = new Set(["PRE", "SCRIPT", "STYLE"]);
    const ALL_SKIP = new Set(["CODE", "PRE", "SCRIPT", "STYLE"]);

    const _insideAny = (node, skipSet) => {
      let p = node.parentElement;
      while (p && p !== container) {
        if (skipSet.has(p.tagName)) return true;
        p = p.parentElement;
      }
      return false;
    };

    // Pass 1: inline <code> from markdown (`entity.id`)
    Array.from(container.querySelectorAll("code")).forEach((codeEl) => {
      if (_insideAny(codeEl, BLOCK_SKIP)) return;
      const text = codeEl.textContent.trim();
      if (ENTITY_RE.test(text)) codeEl.parentNode.replaceChild(this._entityChip(text), codeEl);
    });

    const _collectNodes = (re, skipSet) => {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let n;
      while ((n = walker.nextNode())) {
        re.lastIndex = 0;
        if (!_insideAny(n, skipSet) && re.test(n.textContent)) nodes.push(n);
      }
      return nodes;
    };

    const _replaceInNode = (textNode, re, mustExist) => {
      const text = textNode.textContent;
      re.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let last = 0, anyReplaced = false;
      let m;
      while ((m = re.exec(text)) !== null) {
        const entityId = m[1];
        if (mustExist && !this._hass?.states?.[entityId]) continue;
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        frag.appendChild(this._entityChip(entityId));
        last = m.index + m[0].length;
        anyReplaced = true;
      }
      if (!anyReplaced) return;
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      textNode.parentNode.replaceChild(frag, textNode);
    };

    // Pass 2: raw backtick text (always chip, skip block code only)
    _collectNodes(BACKTICK_RE, BLOCK_SKIP).forEach((n) => _replaceInNode(n, BACKTICK_RE, false));
    // Pass 3: bare entity IDs (chip only when entity exists in hass.states)
    _collectNodes(BARE_RE, ALL_SKIP).forEach((n) => _replaceInNode(n, BARE_RE, true));
  }

  // Convert bullet lists where ≥4 items each contain an entity chip into a compact grid
  _promoteEntityListsToGrid(container) {
    container.querySelectorAll("ul, ol").forEach((list) => {
      const items = Array.from(list.querySelectorAll(":scope > li"));
      const chipItems = items.filter((li) => li.querySelector(".entity-chip[data-entity-id]"));
      if (chipItems.length < 4) return;
      const grid = document.createElement("div");
      grid.className = "entity-result-grid";
      chipItems.forEach((li) => {
        const chip = li.querySelector(".entity-chip[data-entity-id]");
        if (chip) grid.appendChild(chip);  // move (not clone) so data-entity-id stays live
      });
      list.parentNode.replaceChild(grid, list);
    });
  }

  _buildEntityResultGrid(previewJson) {
    try {
      const data = JSON.parse(previewJson);
      if (!data || typeof data !== "object" || data.error || data.info) return null;
      const entries = Object.entries(data);
      if (!entries.length) return null;
      const grid = document.createElement("div");
      grid.className = "entity-result-grid";
      entries.forEach(([entityId, info]) => {
        const domain = entityId.split(".")[0];
        const icon = this._domainIcon(domain);
        const liveState = this._hass?.states?.[entityId];
        const name = liveState?.attributes?.friendly_name || info.name || entityId.split(".")[1];
        const stateVal = this._formatEntityState(liveState) || info.state || "";
        const card = document.createElement("div");
        card.className = "entity-result-card";
        card.title = `${name}\n${entityId}`;
        card.innerHTML = `<div class="erc-icon">${icon}</div><div class="erc-body"><div class="erc-name">${this._escapeHTML(name)}</div><div class="erc-id">${this._escapeHTML(entityId)}</div>${stateVal ? `<div class="erc-state">${this._escapeHTML(stateVal)}</div>` : ""}</div>`;
        card.addEventListener("click", () => {
          this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId } }));
        });
        grid.appendChild(card);
      });
      return grid;
    } catch {
      return null;
    }
  }

  /**
   * Lightweight markdown-to-DOM renderer.
   * Handles: headings, bullet lists (*, -, +, nested), numbered lists,
   * tables (GFM pipes), **bold** inline and paragraphs. Appends rendered
   * nodes directly into `container`.
   *
   * A list item that is nothing but a short **bold** text is an option the
   * user can pick: with `onChoiceClick` it becomes a choice button. Bold
   * elsewhere (labels, paragraphs, table cells) stays bold text, so a click
   * on "Total:" or "18,41" does not send it as a question.
   */
  _renderMarkdown(text, container, onChoiceClick = null) {
    const lines = text.split("\n").flatMap(splitInlineTable);
    let i = 0;

    const appendInline = (parent, str, asChoice = false) => {
      if (!str) return;
      const parts = str.split(/(\*\*[^*\n]+\*\*)/g);
      parts.forEach((part) => {
        const m = part.match(/^\*\*([^*]+)\*\*$/);
        if (m && asChoice && onChoiceClick) {
          const btn = document.createElement("button");
          btn.className = "inline-choice";
          btn.textContent = m[1];
          btn.addEventListener("click", () => {
            const msg = btn.closest(".chat-message");
            if (msg) msg.querySelectorAll(".inline-choice").forEach((b) => b.classList.add("used"));
            onChoiceClick(m[1]);
          });
          parent.appendChild(btn);
        } else if (m) {
          const strong = document.createElement("strong");
          strong.textContent = m[1];
          parent.appendChild(strong);
        } else {
          parent.appendChild(document.createTextNode(part));
        }
      });
    };

    const buildList = (startIndent, ordered) => {
      const list = document.createElement(ordered ? "ol" : "ul");
      const bulletRe = /^(\s*)[*\-+]\s+(.*)$/;
      const numberedRe = /^(\s*)\d+\.\s+(.*)$/;
      while (i < lines.length) {
        const line = lines[i];
        const bm = bulletRe.exec(line);
        const nm = numberedRe.exec(line);
        const match = bm || nm;
        if (!match) break;
        const indent = match[1].length;
        if (indent < startIndent) break;
        if (indent > startIndent) {
          const lastLi = list.lastElementChild || list.appendChild(document.createElement("li"));
          lastLi.appendChild(buildList(indent, !!nm));
          continue;
        }
        const li = document.createElement("li");
        appendInline(li, match[2], CHOICE_ITEM_RE.test(match[2].trim()));
        list.appendChild(li);
        i++;
      }
      return list;
    };

    const buildTable = () => {
      const header = tableCells(lines[i]);
      const aligns = tableCells(lines[i + 1]).map((c) =>
        c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "");
      i += 2;
      const wrap = document.createElement("div");
      wrap.className = "md-table-wrap";
      const table = document.createElement("table");
      table.className = "md-table";
      const row = (cells, tag, parent) => {
        const tr = document.createElement("tr");
        header.forEach((_, col) => {
          const cell = document.createElement(tag);
          if (aligns[col]) cell.style.textAlign = aligns[col];
          appendInline(cell, cells[col] || "");
          tr.appendChild(cell);
        });
        parent.appendChild(tr);
      };
      row(header, "th", table.createTHead());
      const body = table.createTBody();
      while (i < lines.length && TABLE_ROW_RE.test(lines[i])) {
        row(tableCells(lines[i]), "td", body);
        i++;
      }
      wrap.appendChild(table);
      return wrap;
    };

    while (i < lines.length) {
      const line = lines[i];

      if (TABLE_ROW_RE.test(line) && TABLE_SEPARATOR_RE.test(lines[i + 1] || "")) {
        container.appendChild(buildTable());
        continue;
      }

      const hm = line.match(/^(#{1,4})\s+(.+)/);
      if (hm) {
        const level = Math.min(hm[1].length + 3, 6);
        const h = document.createElement(`h${level}`);
        appendInline(h, hm[2]);
        container.appendChild(h);
        i++;
        continue;
      }

      if (/^\s*[*\-+]\s/.test(line)) { container.appendChild(buildList(0, false)); continue; }
      if (/^\s*\d+\.\s/.test(line))  { container.appendChild(buildList(0, true));  continue; }
      if (!line.trim()) { i++; continue; }

      const p = document.createElement("p");
      while (i < lines.length && lines[i].trim() && !/^[#]|^\s*[*\-+]\s|^\s*\d+\./.test(lines[i])
             && !(TABLE_ROW_RE.test(lines[i]) && TABLE_SEPARATOR_RE.test(lines[i + 1] || ""))) {
        appendInline(p, lines[i].trim());
        p.appendChild(document.createTextNode(" "));
        i++;
      }
      container.appendChild(p);
    }
  }

  _renderTextWithAdornments(text, onChoiceClick) {
    const frag = document.createDocumentFragment();
    // Split on **bold** markers, keeping delimiters
    const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
    parts.forEach((part) => {
      const boldMatch = part.match(/^\*\*([^*]+)\*\*$/);
      if (boldMatch) {
        const btn = document.createElement("button");
        btn.className = "inline-choice";
        btn.textContent = boldMatch[1];
        btn.addEventListener("click", () => {
          // Mark all sibling inline-choices as used so only one fires per message
          const msg = btn.closest(".chat-message");
          if (msg) msg.querySelectorAll(".inline-choice").forEach((b) => b.classList.add("used"));
          onChoiceClick(boldMatch[1]);
        });
        frag.appendChild(btn);
      } else {
        frag.appendChild(document.createTextNode(part));
      }
    });
    return frag;
  }

  _extractSuggestions(text) {
    const chips = [];

    // Strategy 1: **bold** action words from bullet list items
    const bulletLines = text.match(/^[\-\*•]\s+.+$/gm) || [];
    if (bulletLines.length >= 2) {
      bulletLines.forEach((line) => {
        const boldMatch = line.match(/\*\*([^*]{1,30})\*\*/);
        if (boldMatch) {
          const label = boldMatch[1].charAt(0).toUpperCase() + boldMatch[1].slice(1);
          if (!chips.includes(label)) chips.push(label);
        }
      });
      if (chips.length >= 2) return chips.slice(0, 6);

      // No bold — use the full bullet text (works for entity IDs and names)
      chips.length = 0;
      // Domain words → HA domain prefixes for entity ID reconstruction
      const _DOMAIN_MAP = {
        switch: "switch", light: "light", sensor: "sensor",
        binary_sensor: "binary_sensor", cover: "cover",
        media_player: "media_player", climate: "climate",
        input_boolean: "input_boolean", scene: "scene",
        script: "script", automation: "automation",
        number: "number", select: "select", button: "button",
      };
      bulletLines.forEach((line) => {
        const stripped = line.replace(/^[\-\*•]\s+/, "");
        // Detect leading domain word (e.g. "Switch: entity_name") before stripping
        const domainMatch = stripped.match(/^(switch|light|sensor|binary[_ ]sensor|cover|media[_ ]player|climate|input[_ ]boolean|scene|script|automation|number|select|button):\s*/i);
        const domainPrefix = domainMatch
          ? (_DOMAIN_MAP[domainMatch[1].toLowerCase().replace(/[\s-]/g, "_")] || "") + "."
          : "";
        const cleaned = stripped
          .replace(/^(or |and |also )?(do you want to |would you prefer to |would you like to |please |i can )/i, "")
          .replace(/\?.*$/, "")
          // Strip "(state: ...)" suffix and similar parenthetical status notes
          .replace(/\s*\(state:[^)]*\)/gi, "")
          .replace(/\s*\([^)]{0,30}\)\s*$/, "")
          // Strip leading domain word — keep entity name only
          .replace(/^(switch|light|sensor|binary.sensor|cover|media.player|climate|input.boolean|scene|script|automation|number|select|button):\s*/i, "")
          .trim();
        // Reconstruct full entity ID when possible (e.g. switch.onoff_keuken_espresso_304)
        const chipValue = (domainPrefix && /^[a-z0-9_]+$/.test(cleaned))
          ? domainPrefix + cleaned
          : cleaned;
        // Skip junk items: only "...", single chars, or empty
        if (chipValue.length > 2 && chipValue !== "..." && chipValue.length < 80 && !chips.includes(chipValue)) chips.push(chipValue);
      });
      if (chips.length >= 2) return chips.slice(0, 6);
      chips.length = 0;
    }

    // Strategy 2: Yes/No binary confirm
    if (/\b(yes|no)\b/i.test(text) && /confirm|proceed|sure/i.test(text)) {
      return ["Yes", "No"];
    }

    // Strategy 3: Quoted strings, strip (e.g., ...) first
    const strippedText = text
      .replace(/\(e\.g\.[^)]*\)/gi, "")
      .replace(/for example[^.,]*/gi, "")
      .replace(/such as[^.,]*/gi, "");
    const allQuoted = [...strippedText.matchAll(/"([^"]{1,40})"/g)].map((m) => m[1]);
    if (allQuoted.length >= 2) {
      allQuoted.forEach((v) => { if (!chips.includes(v)) chips.push(v); });
      return chips.slice(0, 6);
    }

    return chips;
  }

  _appendMessage(text, type, meta = null) {
    const history = this.shadowRoot.getElementById("chat-history");
    const wrap = document.createElement("div");
    wrap.className = `chat-message-wrap ${type}`;

    const msg = document.createElement("div");
    msg.className = `chat-message ${type}`;
    msg.textContent = text;
    wrap.appendChild(msg);

    // Copy button for user and assistant messages
    if (type === "user" || type === "assistant") {
      const copyBtn = document.createElement("button");
      copyBtn.className = "chat-copy-btn";
      copyBtn.title = this._t ? this._t("copy_title") : "Copy";
      copyBtn.textContent = "📋";
      copyBtn.addEventListener("click", () => {
        const t = this._t || ((k) => k);
        const doCopy = navigator.clipboard?.writeText
          ? navigator.clipboard.writeText(text)
          : new Promise((resolve, reject) => {
              try {
                const ta = document.createElement("textarea");
                ta.value = text;
                ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
                document.body.appendChild(ta);
                ta.focus(); ta.select();
                document.execCommand("copy");
                document.body.removeChild(ta);
                resolve();
              } catch (e) { reject(e); }
            });
        doCopy.then(() => {
          copyBtn.textContent = t("copy_done");
          setTimeout(() => (copyBtn.textContent = "📋"), 1500);
        }).catch(() => {
          copyBtn.title = t("copy_failed_title");
          copyBtn.textContent = t("copy_fail");
          setTimeout(() => { copyBtn.textContent = "📋"; copyBtn.title = t("copy_title"); }, 2000);
        });
      });
      wrap.appendChild(copyBtn);
    }

    // Retry button on error messages
    if (type === "error" && this._lastPrompts?.length) {
      const retryBtn = document.createElement("button");
      retryBtn.className = "chat-retry-btn";
      retryBtn.textContent = this._t ? this._t("retry_btn") : "↺ Retry";
      const savedPrompts = this._lastPrompts;
      retryBtn.addEventListener("click", () => {
        wrap.remove();
        this._submitPrompts(savedPrompts);
      });
      wrap.appendChild(retryBtn);
    }

    // Restore Undo button for [CHANGE] messages that have a history_entry_id
    if (type === "assistant" && meta?.history_entry_id) {
      this._restoreActionUndoButton(wrap, meta.history_entry_id);
    }

    history.appendChild(wrap);
    history.scrollTop = history.scrollHeight;
  }

  /**
   * Async fire-and-forget: fetches the action history entry and attaches an
   * Undo button (or "↩ Undone ✓" label) to the given chat message wrapper.
   * Failure is silent — the message still renders without the button.
   */
  async _restoreActionUndoButton(wrap, entryId) {
    if (!this._hass || !entryId) return;
    const t = this._t || ((k) => k);
    try {
      const resp = await this._hass.fetchWithAuth(`/api/kyber/history/actions/${encodeURIComponent(entryId)}`);
      if (!resp.ok) return; // entry not found or error — skip silently
      const entry = await resp.json();

      if (entry.status === "undone") {
        const label = document.createElement("button");
        label.className = "btn-undo";
        label.textContent = t("ai_undone");
        label.disabled = true;
        wrap.appendChild(label);
        return;
      }

      if (entry.status !== "applied") return;
      const undoCount = Array.isArray(entry.undo_plan) ? entry.undo_plan.length : 0;
      if (undoCount === 0) return;

      const undoBtn = document.createElement("button");
      undoBtn.className = "btn-undo";
      undoBtn.textContent = t(undoCount > 1 ? "ai_undo_actions_other" : "ai_undo_actions_one", { n: undoCount });
      undoBtn.addEventListener("click", async () => {
        undoBtn.disabled = true;
        undoBtn.textContent = t("ai_undoing");
        try {
          const r = await this._hass.fetchWithAuth(`/api/kyber/history/actions/${encodeURIComponent(entryId)}/undo`, {
            method: "POST",
          });
          const d = await r.json();
          if (!r.ok || d.status === "failed") throw new Error(d.message || `HTTP ${r.status}`);
          undoBtn.textContent = t("ai_undone");
          undoBtn.disabled = true;
          this._addChatHistory("assistant", `[CHANGE] Undid action history entry ${entryId}`);
          if (typeof this._loadActionHistory === "function") this._loadActionHistory();
        } catch (e) {
          undoBtn.textContent = t("ai_undo_error", { msg: e.message });
          undoBtn.disabled = false;
        }
      });
      wrap.appendChild(undoBtn);
    } catch (_) {
      // Non-fatal — silently skip
    }
  }


  /** Card payload of an AI reply that is persisted with the chat history (null if none). */
  _buildRenderMeta(data) {
    const render = {};
    if (data?.plan && typeof data.plan === "object") render.plan = data.plan;
    if (Array.isArray(data?.yaml_blocks) && data.yaml_blocks.length) render.yaml_blocks = data.yaml_blocks;
    if (data?.clarify?.question) render.clarify = data.clarify;
    if (data?.learned_fact && typeof data.learned_fact === "object") render.learned_fact = data.learned_fact;
    if (Array.isArray(data?.knowledge_used) && data.knowledge_used.length) render.knowledge_used = data.knowledge_used;
    return Object.keys(render).length ? render : null;
  }

  /** Small hint on a card that was rebuilt from the persisted history. */
  _buildRestoredNote() {
    const note = document.createElement("div");
    note.className = "restored-card-note";
    note.textContent = this._t ? this._t("restored_card_note") : "From an earlier visit – check before running it again.";
    return note;
  }

  /**
   * opts.restored: rebuilt from the persisted history after a reload — nothing
   *   runs on its own (no autopilot, no auto-opened editor, no simulation, no
   *   read-only tool re-fetch); finished/dismissed cards keep that state.
   * opts.historyEntry: the persisted entry of this reply; cards record their
   *   state in historyEntry.meta.render.status.
   */
  _appendAIResponse(fullText, yamlBlocks, plan, learnedFact = null, clarify = null, knowledgeIds = [], opts = {}) {
    const t = this._t || ((k) => k);
    const history = this.shadowRoot.getElementById("chat-history");
    const restored = !!opts.restored;
    const historyEntry = opts.historyEntry || null;
    const cardStatus = historyEntry?.meta?.render?.status || {};
    const cardOpts = { restored, historyEntry, status: null };

    // Render clarify block: question + option buttons.
    // Shown INSTEAD of (or before) prose when the AI emits a clarify block.
    if (clarify && clarify.question) {
      const clarifyCard = document.createElement("div");
      clarifyCard.className = "chat-message assistant clarify-card";

      if (clarify.context) {
        const ctx = document.createElement("p");
        ctx.className = "clarify-context";
        ctx.textContent = clarify.context;
        clarifyCard.appendChild(ctx);
      }

      const q = document.createElement("p");
      q.className = "clarify-question";
      q.textContent = clarify.question;
      clarifyCard.appendChild(q);

      // An answered question keeps its text after a reload, but no longer its options
      if (Array.isArray(clarify.options) && clarify.options.length > 0 && cardStatus.clarify !== "done") {
        const chipRow = document.createElement("div");
        chipRow.className = "suggestion-chips";
        clarify.options.forEach((label) => {
          const btn = document.createElement("button");
          btn.className = "suggestion-chip";
          btn.textContent = label;
          btn.addEventListener("click", () => {
            this._setRenderStatus(historyEntry, "clarify", "done");
            clarifyCard.remove();
            this._submitPrompt(label);
          });
          chipRow.appendChild(btn);
        });
        clarifyCard.appendChild(chipRow);
      }

      history.appendChild(clarifyCard);
      history.scrollTop = history.scrollHeight;
      return; // clarify card replaces the normal prose rendering
    }

    // Show the text portion (strip yaml/plan blocks for cleaner display)
    const textOnly = fullText
      .replace(/```yaml[\s\S]*?```/gi, "")
      .replace(/```plan[\s\S]*?```/gi, "")
      .replace(/^#{1,3}\s*[Pp]lan\s*\n\{[\s\S]*?\n\}\s*/gm, "") // strip bare ## Plan {...} blocks
      // Strip leaked tool result markers the model sometimes echoes back
      .replace(/<<\/?TOOL_RESULT>>?/g, "")
      .replace(/\bUser:\s*$/gm, "")
      .trim();
    if (textOnly) {
      // Wrap message + feedback row so hover on the bubble reveals the action row
      const aiWrap = document.createElement("div");
      aiWrap.className = "ai-message-wrap";

      const msg = document.createElement("div");
      msg.className = "chat-message assistant";

      const hasBold = /\*\*[^*\n]+\*\*/.test(textOnly);
      const isQuestion = /\?/.test(textOnly);
      // Show chips when AI is presenting a choice — English and Dutch patterns
      const isChoiceContext = /\b(choose|pick|select|which (?:one|option)|what would you (?:like|prefer)|do you want|I can:?|options?:|confirm|proceed|sure)\b/i.test(textOnly)
        || /\b(welk|welke|welke van|which of|meerdere|multiple|disambig)\b/i.test(textOnly);

      const onChoiceClick = (label) => this._submitPrompt(label);
      this._renderMarkdown(textOnly, msg, onChoiceClick);

      // Replace backtick entity IDs (e.g. `media_player.tv`) with rich entity chips
      this._injectEntityChips(msg);
      // Promote large entity lists (≥4 chips) to compact grid
      this._promoteEntityListsToGrid(msg);

      aiWrap.appendChild(msg);

      // Action row: copy + thumbs up/down
      const actionRow = document.createElement("div");
      actionRow.className = "chat-feedback-row";

      // Copy button
      const aiCopyBtn = document.createElement("button");
      aiCopyBtn.className = "tf-btn-rate chat-copy-btn";
      aiCopyBtn.title = t("copy_title");
      aiCopyBtn.textContent = "📋";
      aiCopyBtn.addEventListener("click", () => {
        const t2 = this._t || ((k) => k);
        const doCopy2 = navigator.clipboard?.writeText
          ? navigator.clipboard.writeText(textOnly)
          : new Promise((resolve, reject) => {
              try {
                const ta = document.createElement("textarea");
                ta.value = textOnly;
                ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
                document.body.appendChild(ta);
                ta.focus(); ta.select();
                document.execCommand("copy");
                document.body.removeChild(ta);
                resolve();
              } catch (e) { reject(e); }
            });
        doCopy2.then(() => {
          aiCopyBtn.textContent = t2("copy_done");
          setTimeout(() => (aiCopyBtn.textContent = "📋"), 1500);
        }).catch(() => {
          aiCopyBtn.title = t2("copy_failed_title");
          aiCopyBtn.textContent = t2("copy_fail");
          setTimeout(() => { aiCopyBtn.textContent = "📋"; aiCopyBtn.title = t2("copy_title"); }, 2000);
        });
      });
      actionRow.appendChild(aiCopyBtn);

      // Thumbs up/down
      // Restored replies without used knowledge have nothing to rate
      if (knowledgeIds !== undefined && !(restored && !knowledgeIds.length)) {
        const upBtn = document.createElement("button");
        upBtn.className = "tf-btn-rate tf-chat-up";
        upBtn.title = t("ai_fb_helpful");
        upBtn.textContent = "👍";
        const downBtn = document.createElement("button");
        downBtn.className = "tf-btn-rate tf-chat-down";
        downBtn.title = t("ai_fb_not_helpful");
        downBtn.textContent = "👎";
        const statusSpan = document.createElement("span");
        statusSpan.className = "tf-status";
        upBtn.addEventListener("click", () => this._submitTurnFeedback(5, knowledgeIds, actionRow));
        downBtn.addEventListener("click", () => this._submitTurnFeedback(1, knowledgeIds, actionRow));
        actionRow.appendChild(upBtn);
        actionRow.appendChild(downBtn);
        actionRow.appendChild(statusSpan);
      }

      aiWrap.appendChild(actionRow);
      history.appendChild(aiWrap);

      // Fallback chips for non-bold question responses (e.g. Yes/No or entity disambiguation).
      // Only shown when the AI is explicitly asking the user to pick an option.
      if (isQuestion && isChoiceContext && !hasBold && !plan) {
        const chips = this._extractSuggestions(textOnly);
        if (chips.length >= 2) {
          const VISIBLE = 6;
          const chipRow = document.createElement("div");
          chipRow.className = "suggestion-chips";

          const makeChip = (label) => {
            const btn = document.createElement("button");
            btn.className = "suggestion-chip";
            btn.textContent = label;
            btn.addEventListener("click", () => {
              chipRow.remove();
              this._submitPrompt(label);
            });
            return btn;
          };

          chips.slice(0, VISIBLE).forEach((label) => chipRow.appendChild(makeChip(label)));

          if (chips.length > VISIBLE) {
            const moreBtn = document.createElement("button");
            moreBtn.className = "suggestion-chip chip-more";
            moreBtn.textContent = t("ai_chips_more", { n: chips.length - VISIBLE });
            moreBtn.addEventListener("click", () => {
              moreBtn.remove();
              chips.slice(VISIBLE).forEach((label) => chipRow.appendChild(makeChip(label)));
            });
            chipRow.appendChild(moreBtn);
          }

          history.appendChild(chipRow);
        }
      }
    }

    // Handle plan blocks. A card the user dismissed stays gone after a reload.
    if (plan && cardStatus.plan !== "dismissed") {
      const planOpts = { ...cardOpts, status: cardStatus.plan || null };
      if (plan.edit_automation) {
        history.appendChild(this._buildEditAutomationCard(plan, planOpts));
      } else if (plan.create_automation) {
        history.appendChild(this._buildCreateAutomationCard(plan, planOpts));
      } else if (plan.run_simulation) {
        if (!restored) this._handleRunSimulation(plan);
      } else if (plan.open_dashboard) {
        const card = this._buildOpenDashboardPrompt(plan);
        history.appendChild(card);
        if (this._autopilot && !restored) {
          setTimeout(() => card.querySelector(".btn-open-editor")?.click(), 300);
        }
      } else if (plan.open_editor) {
        // Auto-open the editor directly — no confirmation needed (but not on reload)
        if (restored) {
          history.appendChild(this._buildOpenEditorPrompt(plan));
        } else if (plan.automation_id && this._openEditor) {
          this._openEditor(plan.automation_id);
          const card = document.createElement("div");
          card.className = "open-editor-prompt";
          card.innerHTML = `<div class="open-editor-summary">📝 ${this._escapeHtml(plan.summary || t("ai_automation_editor_opened"))}</div>`;
          history.appendChild(card);
        } else {
          const card = this._buildOpenEditorPrompt(plan);
          history.appendChild(card);
        }
      } else if (plan.actions && plan.actions.length > 0) {
        const READ_TOOL_TYPES = new Set([
          "list_entities_by_domain", "get_entity_state", "get_area_entities",
          "list_entities_by_label", "search_entities", "get_areas", "get_labels",
        ]);
        const allToolCalls = plan.actions.every((a) => READ_TOOL_TYPES.has(a.type));
        if (allToolCalls) {
          // Auto-execute read-only tool calls without showing proposal card.
          // Not repeated on reload: the reply text already carries the answer.
          if (!restored) this._autoExecuteToolPlan(plan);
        } else {
          history.appendChild(this._buildPlanCard(plan, planOpts));
        }
      }
    }

    // A plan block the backend could not parse is cut from the bubble above;
    // say so instead of ending the reply on a dangling colon.
    const unreadPlan = !plan && /```plan\s*([\s\S]+?)\s*```/i.exec(fullText || "");
    if (unreadPlan) {
      const note = document.createElement("div");
      note.className = "plan-unreadable";
      note.innerHTML = `
        <div class="plan-unreadable-text">⚠ ${this._escapeHtml(t("ai_plan_unreadable"))}</div>
        <details><summary>${this._escapeHtml(t("ai_plan_unreadable_raw"))}</summary><pre></pre></details>
      `;
      note.querySelector("pre").textContent = unreadPlan[1];
      history.appendChild(note);
    }

    // Show memory suggestion card if the backend extracted a learned fact
    if (learnedFact) {
      history.appendChild(this._buildMemoryCard(learnedFact, { ...cardOpts, status: cardStatus.learned_fact || null }));
    }

    // Show each YAML block with an Apply button (when editor is open)
    yamlBlocks.forEach((block) => {
      const container = document.createElement("div");
      container.className = "yaml-suggestion";
      const label = this._editorMode === "dashboard" ? t("ai_yaml_apply_dashboard") : t("ai_yaml_apply_editor");
      container.innerHTML = `
        <pre>${this._escapeHtml(block)}</pre>
        <button>${label}</button>
      `;
      const applyBtn = container.querySelector("button");
      applyBtn.addEventListener("click", () => {
        this._setEditorContent(block);
        applyBtn.disabled = true;
        applyBtn.textContent = t("ai_yaml_applied");
        this._setEditorStatus(this._editorMode === "dashboard"
          ? t("ai_yaml_applied_dashboard_status")
          : t("ai_yaml_applied_editor_status"));
      });
      history.appendChild(container);
      // Autopilot: auto-apply YAML when editor is already open
      if (this._autopilot && !restored && this.shadowRoot.getElementById("editor-container")?.classList.contains("open")) {
        setTimeout(() => applyBtn.click(), 300);
      }
    });

    history.scrollTop = history.scrollHeight;
  }

  _buildOpenDashboardPrompt(plan) {
    const t = this._t || ((k) => k);
    const card = document.createElement("div");
    card.className = "open-editor-prompt";
    const targetLabel = plan.url_path ? ` (${plan.url_path})` : "";
    card.innerHTML = `
      <div class="open-editor-summary">${this._escapeHtml(plan.summary || t("ai_edit_dashboard"))}</div>
      <button class="btn-open-editor">${t("ai_open_dashboard_editor", { target: this._escapeHtml(targetLabel) })}</button>
    `;
    card.querySelector(".btn-open-editor").addEventListener("click", () => {
      this._openDashboard(plan.url_path || null);
      const btn = card.querySelector(".btn-open-editor");
      btn.disabled = true;
      btn.textContent = t("ai_dashboard_editor_opened");
    });
    return card;
  }

  _buildOpenEditorPrompt(plan) {
    const t = this._t || ((k) => k);
    const card = document.createElement("div");
    card.className = "open-editor-prompt";

    card.innerHTML = `
      <div class="open-editor-summary">${this._escapeHtml(plan.summary || t("ai_edit_automation"))}</div>
      <button class="btn-open-editor">${t("ai_open_yaml_editor")}</button>
    `;

    card.querySelector(".btn-open-editor").addEventListener("click", () => {
      this._openEditor(plan.automation_id);
      const btn = card.querySelector(".btn-open-editor");
      btn.disabled = true;
      btn.textContent = t("ai_editor_opened");
    });

    return card;
  }

  /** Apply run_simulation mocks to the most recent open automation tester in chat. */
  _handleRunSimulation(plan) {
    const history = this.shadowRoot?.getElementById("chat-history");
    if (!history) return;
    const cards = [...history.querySelectorAll(".automation-edit-card[data-automation-id]")].reverse();
    const targetCard = cards.find((c) =>
      !plan.automation_id || c.dataset.automationId === String(plan.automation_id)
    );
    if (!targetCard) return;

    const applyMocksAndRun = () => {
      const mocks = plan.mocks || {};
      Object.entries(mocks).forEach(([eid, val]) => {
        const inp = targetCard.querySelector(`.sim-mock-input[data-eid="${eid}"]`);
        if (inp) { inp.value = val; inp.dispatchEvent(new Event("input")); }
      });
      targetCard.querySelector(".sim-run-btn")?.click();
    };

    const existingTester = targetCard.querySelector(".ae-tester");
    if (existingTester) {
      applyMocksAndRun();
    } else {
      // Open tester first, then apply
      const testBtn = targetCard.querySelector(".ae-btn-test");
      if (testBtn && testBtn.style.display !== "none") {
        testBtn.click();
        setTimeout(applyMocksAndRun, 100);
      } else {
        // Expand first, then test
        targetCard.querySelector(".ae-btn-expand")?.click();
        setTimeout(() => { targetCard.querySelector(".ae-btn-test")?.click(); setTimeout(applyMocksAndRun, 100); }, 100);
      }
    }
  }


  async _autoExecuteToolPlan(plan) {
    const history = this.shadowRoot?.getElementById("chat-history");
    if (!history) return;
    const t = this._t || ((k) => k);

    const spinner = document.createElement("div");
    spinner.className = "chat-message assistant";
    spinner.textContent = t("ai_tool_fetching");
    history.appendChild(spinner);
    history.scrollTop = history.scrollHeight;

    try {
      const resp = await this._hass.fetchWithAuth("/api/kyber/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actions: plan.actions }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        spinner.remove();
        const errMsg = data?.error || data?.message || `HTTP ${resp.status}`;
        const msg = document.createElement("div");
        msg.className = "chat-message assistant";
        msg.textContent = t("ai_tool_fetch_failed_msg", { msg: errMsg });
        history.appendChild(msg);
        this._setStatus(t("ai_tool_fetch_failed", { msg: errMsg }), "error");
        history.scrollTop = history.scrollHeight;
        return;
      }
      const results = data.results || [];
      spinner.remove();

      // Display the tool results as formatted assistant messages
      const ENTITY_TOOL_TYPES = new Set([
        "search_entities", "list_entities_by_domain", "get_area_entities",
        "list_entities_by_label", "get_integration_entities", "list_entities_without_area",
      ]);
      results.forEach((r) => {
        const msg = document.createElement("div");
        msg.className = "chat-message assistant";
        const toolData = r.tool_result || r;
        // Render entity tools as a visual grid instead of raw JSON
        if (ENTITY_TOOL_TYPES.has(r.type)) {
          const grid = this._buildEntityResultGrid(JSON.stringify(toolData));
          if (grid) {
            const label = document.createElement("div");
            label.style.cssText = "font-size:11px;opacity:0.55;margin-bottom:4px;";
            label.textContent = `📋 ${r.type}`;
            msg.appendChild(label);
            msg.appendChild(grid);
            history.appendChild(msg);
            return;
          }
        }
        const formatted = JSON.stringify(toolData, null, 2);
        msg.textContent = `📋 ${r.type}:\n${formatted}`;
        history.appendChild(msg);
      });
      history.scrollTop = history.scrollHeight;
    } catch (err) {
      spinner.textContent = t("ai_tool_fetch_failed_msg", { msg: err.message });
    }
  }

  _showThinking() {
    const history = this.shadowRoot?.getElementById("chat-history");
    if (!history) return;
    this._hideThinking(); // ensure no duplicate
    const t = this._t || ((k) => k);
    const bubble = document.createElement("div");
    bubble.id = "kyber-thinking-bubble";
    bubble.className = "chat-message assistant";
    bubble.innerHTML = `
      <div class="thinking-bubble">
        <div class="thinking-header">
          <div class="thinking-dots">
            <span></span><span></span><span></span>
          </div>
          <span class="thinking-label">${this._t ? this._t("thinking") : "Thinking…"}</span>
          <button class="thinking-cancel" id="kyber-thinking-cancel" title="${this._escapeAttr(t("ai_cancel_request"))}">${t("ae_cancel")}</button>
        </div>
        <div class="thinking-events" id="kyber-thinking-events"></div>
      </div>
    `;
    history.appendChild(bubble);
    history.scrollTop = history.scrollHeight;
    const cancelBtn = bubble.querySelector("#kyber-thinking-cancel");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", () => this._cancelChat());
    }
  }

  _setThinkingLabel(label) {
    const el = this.shadowRoot?.querySelector("#kyber-thinking-bubble .thinking-label");
    if (el) el.textContent = label;
  }

  /**
   * Append a thinking event item to the thinking bubble.
   * @param {string} cssClass  - span CSS class (e.g. "thinking-info")
   * @param {string} text      - PLAIN TEXT — will be set via textContent (safe)
   * @param {string} [prefix]  - optional emoji/prefix prepended as text
   */
  _appendThinkingEvent(cssClass, text, prefix = "") {
    const events = this.shadowRoot?.getElementById("kyber-thinking-events");
    if (!events) return;
    const item = document.createElement("div");
    item.className = "thinking-event";
    const span = document.createElement("span");
    span.className = cssClass;
    span.textContent = (prefix ? prefix + " " : "") + text;
    item.appendChild(span);
    events.appendChild(item);
    const history = this.shadowRoot?.getElementById("chat-history");
    if (history) history.scrollTop = history.scrollHeight;
  }

  /**
   * Append a multi-element thinking event (tool calls).
   * All content MUST be pre-escaped with _escapeHTML before calling this.
   * @param {string} trustedHtml - HTML where all user data is already escaped
   */
  _appendThinkingEventHTML(trustedHtml) {
    const events = this.shadowRoot?.getElementById("kyber-thinking-events");
    if (!events) return;
    const item = document.createElement("div");
    item.className = "thinking-event";
    item.innerHTML = trustedHtml;
    events.appendChild(item);
    const history = this.shadowRoot?.getElementById("chat-history");
    if (history) history.scrollTop = history.scrollHeight;
  }

  /** Translated text of a backend progress event; the English text when the key is unknown. */
  _progressText(key, params, fallback) {
    const t = this._t || ((k) => k);
    if (key) {
      const text = t(key, params || {});
      if (text !== key) return text;
    }
    return fallback || "";
  }

  _renderProgressEvent(ev) {
    if (!ev || !ev.type) return;
    const t = this._t || ((k) => k);
    if (ev.type === "info") {
      this._appendThinkingEvent("thinking-info", this._progressText(ev.key, ev.params, ev.message), "ℹ️");
    } else if (ev.type === "tool_call") {
      const args = ev.args ? Object.entries(ev.args).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ") : "";
      this._setThinkingLabel(t("ai_calling_tool"));
      this._appendThinkingEventHTML(
        `<span class="thinking-tool-name">🔧 ${this._escapeHTML(ev.name || "?")}</span>` +
        (args ? `<span class="thinking-tool-args"> (${this._escapeHTML(args)})</span>` : "") +
        `<span class="thinking-tool-status thinking-tool-running"> …</span>`
      );
    } else if (ev.type === "tool_result") {
      // Update the most recent matching tool_call event in-place
      const events = this.shadowRoot?.getElementById("kyber-thinking-events");
      if (events) {
        const items = events.querySelectorAll(".thinking-event");
        for (let i = items.length - 1; i >= 0; i--) {
          const nameEl = items[i].querySelector(".thinking-tool-name");
          const statusEl = items[i].querySelector(".thinking-tool-status");
          if (nameEl && statusEl && nameEl.textContent.includes(ev.name) &&
              statusEl.classList.contains("thinking-tool-running")) {
            statusEl.classList.remove("thinking-tool-running");
            statusEl.classList.add("thinking-tool-done");
            statusEl.textContent = ` → ${this._progressText(ev.summary_key, ev.summary_params, ev.summary) || t("ai_tool_done")}`;
            if (ev.preview) {
              items[i].dataset.preview = ev.preview;
              items[i].dataset.toolName = ev.name || "";
              items[i].style.cursor = "pointer";
              items[i].title = t("ai_tool_view_results");
              items[i].addEventListener("click", () => {
                let existing = items[i].querySelector(".thinking-tool-preview, .entity-result-grid");
                if (existing) { existing.remove(); return; }
                // For entity search tools, show rich entity grid
                const isEntityTool = ["search_entities", "list_entities_by_domain",
                  "get_area_entities", "list_entities_by_label", "get_integration_entities",
                  "list_entities_without_area"].includes(items[i].dataset.toolName);
                if (isEntityTool) {
                  const grid = this._buildEntityResultGrid(items[i].dataset.preview);
                  if (grid) { items[i].appendChild(grid); return; }
                }
                const pre = document.createElement("pre");
                pre.className = "thinking-tool-preview";
                pre.textContent = items[i].dataset.preview;
                items[i].appendChild(pre);
              });
            }
            break;
          }
        }
      }
      this._setThinkingLabel(t("thinking"));
    } else if (ev.type === "thinking") {
      this._setThinkingLabel(ev.stage === "follow_up" ? t("ai_reasoning_results") : t("thinking"));
    } else if (ev.type === "warning") {
      this._appendThinkingEvent("thinking-warning", this._progressText(ev.key, ev.params, ev.message), "⚠️");
    } else if (ev.type === "error") {
      this._appendThinkingEvent("thinking-error", this._progressText(ev.key, ev.params, ev.message) || t("ai_error_fallback"), "⚠️");
    }
  }

  /**
   * Poll the progress events of a running turn until `stop` (an AbortSignal)
   * fires. The signal also cancels a poll in flight and cuts the pause short,
   * so nothing of the poll runs on after the turn.
   */
  async _pollProgress(requestId, stop) {
    let cursor = 0;
    let polls = 0;
    let consecutiveFails = 0;
    while (!stop.aborted && this._pollAllowed()) {
      try {
        const r = await this._hass.fetchWithAuth(
          `/api/kyber/progress?id=${encodeURIComponent(requestId)}&since=${cursor}`,
          { signal: stop },
        );
        if (this._noteAuthRejected(r)) {
          console.warn("[kyber] progress poll stopped: 401 unauthorized");
          return;
        }
        if (r.ok) {
          consecutiveFails = 0;
          const data = await r.json();
          polls += 1;
          if (data.events && data.events.length) {
            console.debug("[kyber] progress", data.events.length, "new events, status:", data.status);
          }
          for (const ev of (data.events || [])) {
            try { this._renderProgressEvent(ev); }
            catch (err) { console.error("[kyber] render progress event failed", err, ev); }
          }
          cursor = data.next || cursor;
          if (data.status === "done") return;
        } else {
          consecutiveFails += 1;
          console.warn("[kyber] progress fetch HTTP", r.status);
          if (consecutiveFails >= 5) {
            console.warn("[kyber] progress poll stopped after", consecutiveFails, "consecutive failures");
            return;
          }
        }
      } catch (err) {
        if (stop.aborted) break; // the turn ended while this poll was in flight
        consecutiveFails += 1;
        console.warn("[kyber] progress poll error", err);
        if (consecutiveFails >= 5) return;
      }
      await _pauseUnlessStopped(200, stop);
    }
    console.debug("[kyber] progress polling stopped after", polls, "polls");
  }

  _hideThinking() {
    this.shadowRoot?.getElementById("kyber-thinking-bubble")?.remove();
  }

  /**
   * Returns (or lazily creates) the area-approval bar above the chat history.
   * The bar is a flex column of pending area-assignment chips.
   */
  _getOrCreateAreaBar() {
    const shadow = this.shadowRoot;
    if (!shadow) return null;
    let bar = shadow.getElementById("area-approval-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "area-approval-bar";
      bar.className = "area-approval-bar";
      const history = shadow.getElementById("chat-history");
      if (history) history.parentNode.insertBefore(bar, history);
      else shadow.querySelector(".chat-pane")?.appendChild(bar);
    }
    return bar;
  }

  _renderAreaSuggestionChip(suggestion) {
    const bar = this._getOrCreateAreaBar();
    if (!bar) return;
    const t = this._t || ((k) => k);

    const chip = document.createElement("div");
    chip.className = "kyber-area-suggestion-chip";
    chip.dataset.suggestionId = suggestion.id;

    const name = this._escapeHtml(suggestion.friendly_name || suggestion.entity_id);
    const area = this._escapeHtml(suggestion.suggested_area_name);
    const nameHtml = `<strong>${name}</strong>`;
    const areaHtml = `<strong>${area}</strong>`;

    /** Remove this chip and clean up bar when all chips are done. */
    const _maybeHideBar = () => {
      if (!bar.querySelector(".kyber-area-suggestion-chip:not(.area-chip-done)")) {
        setTimeout(() => {
          bar.querySelectorAll(".area-chip-done").forEach((c) => c.remove());
        }, 1800);
      }
    };

    if (suggestion.applied) {
      chip.innerHTML = `
        <span class="area-chip-icon">🏠</span>
        <span class="area-chip-text">${t("ai_area_assigned_to", { name: nameHtml, area: areaHtml })}</span>
        <button class="kyber-area-undo-btn">${t("ae_undo")}</button>
      `;
      chip.querySelector(".kyber-area-undo-btn").addEventListener("click", async (evt) => {
        evt.stopPropagation();
        const btn = chip.querySelector(".kyber-area-undo-btn");
        btn.disabled = true; btn.textContent = "…";
        try {
          await this._hass.callApi("POST", "kyber/execute", {
            actions: [{ type: "assign_area", entity_id: suggestion.entity_id, area_id: suggestion.undo_area_id || "" }],
            approved: true,
          });
          await this._hass.callApi("POST", "kyber/area_suggestions/dismiss", { id: suggestion.id });
          chip.innerHTML = `<span class="area-chip-icon">↩</span><span class="area-chip-text">${t("ai_area_moved_back", { name: nameHtml })}</span>`;
          chip.classList.add("area-chip-done");
          _maybeHideBar();
        } catch (err) {
          btn.textContent = t("ai_error_short"); btn.disabled = false;
        }
      });
    } else {
      chip.innerHTML = `
        <span class="area-chip-icon">🏠</span>
        <span class="area-chip-text">${t("ai_area_assign_question", { name: nameHtml, area: areaHtml })}</span>
        <button class="kyber-area-apply-btn">${t("ai_area_assign")}</button>
        <button class="kyber-area-dismiss-btn">✕</button>
      `;
      chip.querySelector(".kyber-area-apply-btn").addEventListener("click", async (evt) => {
        evt.stopPropagation();
        const btn = chip.querySelector(".kyber-area-apply-btn");
        btn.disabled = true; btn.textContent = "…";
        try {
          await this._hass.callApi("POST", "kyber/execute", {
            actions: [{ type: "assign_area", entity_id: suggestion.entity_id, area_id: suggestion.suggested_area_id }],
            approved: true,
          });
          await this._hass.callApi("POST", "kyber/area_suggestions/dismiss", { id: suggestion.id });
          chip.innerHTML = `<span class="area-chip-icon">✓</span><span class="area-chip-text">${t("ai_area_was_assigned", { name: nameHtml, area: areaHtml })}</span>`;
          chip.classList.add("area-chip-done");
          _maybeHideBar();
        } catch (err) {
          btn.textContent = t("ai_error_short"); btn.disabled = false;
        }
      });
      chip.querySelector(".kyber-area-dismiss-btn").addEventListener("click", async (evt) => {
        evt.stopPropagation();
        try {
          await this._hass.callApi("POST", "kyber/area_suggestions/dismiss", { id: suggestion.id });
        } catch (_) { /* non-critical */ }
        chip.remove();
        _maybeHideBar();
      });
    }

    bar.appendChild(chip);
  }

  /**
   * Show a brief floating toast notification at the top of the panel.
   * Used to surface learned facts from the correction micro-agent.
   *
   * @param {string} message - text to display
   * @param {number} [duration=4000] - milliseconds before auto-dismiss
   */
  _showToast(message, duration = 4000) {
    const shadow = this.shadowRoot;
    if (!shadow) return;
    const toast = document.createElement("div");
    toast.className = "kyber-toast";
    toast.textContent = message;
    shadow.appendChild(toast);
    // Animate in
    requestAnimationFrame(() => toast.classList.add("kyber-toast--visible"));
    setTimeout(() => {
      toast.classList.remove("kyber-toast--visible");
      toast.addEventListener("transitionend", () => toast.remove(), { once: true });
      // Fallback removal if transitionend never fires
      setTimeout(() => toast.remove(), 500);
    }, duration);
  }
};
