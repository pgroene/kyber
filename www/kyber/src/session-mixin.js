export const SessionMixin = (Base) => class extends Base {
  _sanitizeHistoryForPersistence(messages) {
    if (!Array.isArray(messages)) return [];
    return messages
      .map((msg) => {
        const entry = {
          role: msg?.role === "user" ? "user" : "assistant",
          content: String(msg?.content || "").trim(),
        };
        const meta = this._pickPersistedMeta(msg?.meta);
        if (meta) entry.meta = meta;
        return entry;
      })
      .filter((msg) => msg.content.length > 0)
      .slice(-200);
  }

  /**
   * Keep only the meta fields that survive a page reload:
   * - history_entry_id: restores the Undo button of a [CHANGE] message
   * - render: the cards of an AI reply (plan, YAML, clarify, memory) and their
   *   state, so the reply is rebuilt as cards instead of plain text
   */
  _pickPersistedMeta(meta) {
    if (!meta || typeof meta !== "object") return null;
    const out = {};
    if (meta.history_entry_id) out.history_entry_id = meta.history_entry_id;
    if (meta.render && typeof meta.render === "object") out.render = meta.render;
    return Object.keys(out).length ? out : null;
  }

  /**
   * Remember what happened to a card of a persisted AI reply ("done" after a
   * successful execute/apply/save, "dismissed" after cancel), so the card is
   * not offered for a second run after a reload.
   */
  _setRenderStatus(historyEntry, card, status) {
    const render = historyEntry?.meta?.render;
    if (!render) return;
    render.status = { ...(render.status || {}), [card]: status };
    this._persistHistory();
  }

  /** Render one persisted message the way it looked when it was first shown. */
  _renderRestoredMessage(msg) {
    if (msg.role === "user") {
      this._appendMessage(msg.content, "user");
      return;
    }
    const render = msg.meta?.render;
    // Internal [CHANGE] log lines stay plain text (with their Undo button)
    if (!render && msg.content.startsWith("[CHANGE]")) {
      this._appendMessage(msg.content, "assistant", msg.meta || null);
      return;
    }
    this._appendAIResponse(
      msg.content,
      render?.yaml_blocks || [],
      render?.plan || null,
      render?.learned_fact || null,
      render?.clarify || null,
      render?.knowledge_used || [],
      { restored: true, historyEntry: msg },
    );
  }

  _resetChatView() {
    const history = this.shadowRoot.getElementById("chat-history");
    if (!history) return;
    history.innerHTML = `<div class="chat-message assistant">${this._escapeHtml(this._DEFAULT_GREETING)}</div>`;
  }

  _addChatHistory(role, content, meta = null) {
    const text = String(content || "").trim();
    if (!text) return;
    const entry = { role: role === "user" ? "user" : "assistant", content: text };
    const keptMeta = this._pickPersistedMeta(meta);
    if (keptMeta) entry.meta = keptMeta;
    this._chatHistory.push(entry);
    this._persistHistory();
    // Auto-generate session title every 5 messages
    if (this._chatHistory.length % 5 === 0) {
      this._autoNameSession();
    }
    return entry;
  }

  /**
   * Run a write to the stored chat history after the ones before it. Fired
   * concurrently, an older snapshot could land after a newer one, or a save
   * after a reset could bring the cleared chat back.
   */
  _queueHistoryWrite(write) {
    const run = (this._historySaving || Promise.resolve()).then(write);
    this._historySaving = run.catch(() => {});
    return run;
  }

  /** Save the chat history as it is now, for the session it belongs to. */
  _persistHistory() {
    if (!this._hass) return Promise.resolve();
    const body = {
      history: this._sanitizeHistoryForPersistence(this._chatHistory),
      compacted_summary: String(this._compactedSummary || "").trim(),
      compacted_changes: this._compactedChanges,
    };
    if (this._activeSessionId) body.session_id = this._activeSessionId;
    return this._queueHistoryWrite(() => this._hass.callApi("POST", "kyber/history", body))
      .catch((err) => console.warn("[Kyber] _persistHistory error:", err));
  }

  /**
   * Load the active session from the server. `_historyRestoring` is set while
   * a load runs; an answer that arrives after a session change is ignored.
   */
  async _restorePersistedHistory() {
    if (!this._hass) return;
    const gen = this._chatGen;
    const load = this._hass.callApi("GET", "kyber/history");
    this._historyRestoring = load;
    try {
      const data = await load;
      if (gen !== this._chatGen) return;
      const persistedHistory = this._sanitizeHistoryForPersistence(data?.history || []);
      const persistedSummary = String(data?.compacted_summary || "").trim();
      const persistedChanges = Array.isArray(data?.compacted_changes)
        ? data.compacted_changes.filter((c) => typeof c === "string" && c.trim())
        : [];

      // Capture session metadata
      this._activeSessionId = data?.session_id || null;
      this._activeSessionName = data?.session_name || "Session 1";
      this._applyPromptHistory(data?.prompts);

      // Only apply restored data if nothing has been written in-memory yet.
      // This avoids races with tests and with very early user interactions.
      if (this._chatHistory.length === 0 && !this._compactedSummary && !this._compactedChanges.length) {
        this._chatHistory = persistedHistory;
        this._compactedSummary = persistedSummary;
        this._compactedChanges = persistedChanges;
        this._resetChatView();
        this._chatHistory.forEach((msg) => this._renderRestoredMessage(msg));
        console.log("[Kyber] restored", persistedHistory.length, "messages from history");
      }
      this._updateSessionIndicator();
    } catch (err) {
      // Non-fatal: keep what is in memory (a message sent meanwhile stays)
      console.warn("[Kyber] restoring chat history failed:", err);
    } finally {
      if (this._historyRestoring === load) this._historyRestoring = null;
      this._historyRestored = true;
    }
  }

  async _clearHistory() {
    this._beginChatGeneration();
    this._chatHistory = [];
    this._compactedSummary = "";
    this._compactedChanges = [];
    this._resetChatView();
    const t = this._t || ((k) => k);
    try {
      const query = this._activeSessionId ? `?session_id=${encodeURIComponent(this._activeSessionId)}` : "";
      await this._queueHistoryWrite(() => this._hass.callApi("DELETE", `kyber/history${query}`));
      this._setStatus(t("ss_history_cleared"));
      this._showContextRefreshedMessage(t("ss_history_cleared"));
    } catch (err) {
      this._setStatus(t("ss_history_clear_failed", { msg: err.message || String(err) }), "error");
    }
  }

  /**
   * Make another session the current one in memory (the server already
   * switched). A running answer, queued prompts and a pending compaction stay
   * with the old session; the chat and prompt history start empty until loaded.
   */
  _enterSession(sessionId, name) {
    this._beginChatGeneration();
    this._activeSessionId = sessionId;
    this._activeSessionName = name;
    this._chatHistory = [];
    this._compactedSummary = "";
    this._compactedChanges = [];
    this._promptHistory = [];
    this._resetHistoryNav();
  }

  _getActiveSession() {
    return this._activeSessionId ? { id: this._activeSessionId, name: this._activeSessionName || "Session 1" } : null;
  }

  _updateSessionIndicator() {
    const name = this._activeSessionName || "";
    const indicator = this.shadowRoot?.getElementById("session-indicator");
    if (indicator) indicator.textContent = name;
  }

  async _autoNameSession() {
    if (!this._hass || !this._activeSessionId) return;
    // Only use real user/assistant exchanges (skip internal [CHANGE] messages)
    const messages = this._chatHistory.filter(
      (m) => !m.content.startsWith("[CHANGE]") && !m.content.startsWith("I saved")
    );
    if (messages.length < 2) return;
    try {
      const resp = await this._hass.fetchWithAuth("/api/kyber/sessions/name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages }),
      });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data.name) {
        this._activeSessionName = data.name;
        this._updateSessionIndicator();
      }
    } catch (_) {
      // Non-fatal — session keeps its current name
    }
  }

  async _loadSessionList() {
    if (!this._hass) return [];
    try {
      const resp = await this._hass.fetchWithAuth("/api/kyber/sessions");
      if (!resp.ok) return [];
      const data = await resp.json();
      this._sessions = (data.sessions || []).map((s) => ({ id: s.id, name: s.name, history: Array(s.message_count), active: s.active }));
      return this._sessions;
    } catch (_) {
      return [];
    }
  }

  async _createSession(name) {
    if (!this._hass) return;
    const resp = await this._hass.fetchWithAuth("/api/kyber/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, switch: true }),
    });
    const t = this._t || ((k) => k);
    if (!resp.ok) {
      this._appendMessage(t("ss_create_failed", { status: resp.status }), "assistant");
      return;
    }
    const data = await resp.json();
    this._enterSession(data.session_id, data.name);
    this._resetChatView();
    this._updateSessionIndicator();
    this._showContextRefreshedMessage(t("ss_new_session_started"));
  }

  async _switchSession(nameOrId) {
    if (!this._hass) return;
    const t = this._t || ((k) => k);
    const sessions = await this._loadSessionList();
    const num = parseInt(nameOrId, 10);
    const target = !isNaN(num) && num >= 1 && num <= sessions.length
      ? sessions[num - 1]
      : sessions.find((s) => s.name.toLowerCase() === nameOrId.toLowerCase() || s.id === nameOrId);
    if (!target) {
      this._appendMessage(t("ss_not_found", { name: nameOrId }), "assistant");
      return;
    }
    const switchResp = await this._hass.fetchWithAuth("/api/kyber/sessions", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "switch", session_id: target.id }),
    });
    if (!switchResp.ok) {
      this._appendMessage(t("ss_switch_failed", { status: switchResp.status }), "assistant");
      return;
    }
    this._enterSession(target.id, target.name);
    await this._restorePersistedHistory();
    this._appendMessage(t("ss_switched", { name: target.name }), "assistant");
    this._showContextRefreshedMessage(t("ss_session_switched"));
  }

  async _renameSession(newName) {
    if (!this._hass) return;
    const resp = await this._hass.fetchWithAuth("/api/kyber/sessions", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rename", name: newName }),
    });
    const t = this._t || ((k) => k);
    if (!resp.ok) {
      this._appendMessage(t("ss_rename_failed", { status: resp.status }), "assistant");
      return;
    }
    const oldName = this._activeSessionName;
    this._activeSessionName = newName;
    this._updateSessionIndicator();
    this._appendMessage(t("ss_renamed", { old: oldName, name: newName }), "assistant");
  }

  async _deleteSession(sessionId) {
    if (!this._hass) return;
    const resp = await this._hass.fetchWithAuth("/api/kyber/sessions", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId }),
    });
    const t = this._t || ((k) => k);
    if (!resp.ok) {
      this._appendMessage(t("ss_delete_failed", { status: resp.status }), "assistant");
      return;
    }
    const data = await resp.json();
    this._enterSession(data.active_session, this._activeSessionName);
    await this._restorePersistedHistory();
    this._appendMessage(t("ss_deleted"), "assistant");
  }

  async _handleSessionCommand(argStr) {
    const parts = argStr.match(/^(\w+)(?:\s+(.*))?$/i);
    const sub = parts ? parts[1].toLowerCase() : "";
    const rest = parts ? (parts[2] || "").trim() : "";
    const t = this._t || ((k) => k);

    if (!sub || sub === "list") {
      const sessions = await this._loadSessionList();
      if (!sessions.length) {
        this._appendMessage(t("ss_no_sessions"), "assistant");
        return;
      }
      const lines = sessions.map((s, i) => {
        const params = { num: i + 1, name: s.name, n: s.history.length };
        return s.id === this._activeSessionId
          ? t("ss_list_line_active", params)
          : t("ss_list_line", params);
      });
      this._appendMessage(t("ss_list_header") + "\n" + lines.join("\n"), "assistant");
      return;
    }
    if (sub === "new") {
      const name = rest || `Session ${(this._sessions || []).length + 1}`;
      await this._createSession(name);
      this._appendMessage(t("ss_started", { name }), "assistant");
      return;
    }
    if (sub === "switch") {
      if (!rest) { this._appendMessage(t("ss_switch_usage"), "assistant"); return; }
      await this._switchSession(rest);
      return;
    }
    if (sub === "delete") {
      const session = this._getActiveSession();
      if (!session) { this._appendMessage(t("ss_no_active"), "assistant"); return; }
      this._buildCommandCard({
        icon: "🗑",
        title: t("ss_delete_title", { name: session.name }),
        detail: t("ss_delete_detail", { n: (this._chatHistory || []).length }),
        danger: true,
        onConfirm: async () => { await this._deleteSession(session.id); },
      });
      return;
    }
    this._appendMessage(t("ss_unknown_sub", { sub }), "assistant");
  }

  _logChange(description) {
    const entry = { role: "assistant", content: `[CHANGE] ${description}` };
    this._addChatHistory(entry.role, entry.content);
  }
};
