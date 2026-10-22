// Prompt input: sending, the queue of prompts typed while an answer is
// running, and the per-session prompt history recalled with the arrow keys.
// Enter during an answer queues the prompt (as in terminal chat clients); when the
// answer is done the queued prompts go out together as one request but stay
// separate bubbles in the chat; ↑ on an empty input takes them back for
// editing; Esc cancels the running answer.

// Keep in sync with _PROMPT_HISTORY_MAX in session_and_storage.py
export const PROMPT_HISTORY_MAX = 100;

/** Prompt history with `prompt` appended: a direct repeat is kept once, newest last. */
export function appendPrompt(history, prompt) {
  const text = String(prompt || "").trim();
  const list = Array.isArray(history) ? history : [];
  if (!text || list[list.length - 1] === text) return list.slice(-PROMPT_HISTORY_MAX);
  return [...list, text].slice(-PROMPT_HISTORY_MAX);
}

export const PromptInputMixin = (Base) => class extends Base {
  /** Send what is in the input (Enter, send button). */
  _askAI() {
    const input = this.shadowRoot.getElementById("prompt-input");
    const prompt = (input?.value || "").trim();
    if (!prompt) return;
    input.value = "";
    this._resetHistoryNav();
    this._recordPrompt(prompt);
    return this._submitPrompt(prompt);
  }

  /**
   * Run one prompt: a slash command at once, anything for the AI now or, while
   * an answer is running, after it. Never touches the input, so a chip, retry
   * or YAML-help click keeps the draft the user is typing.
   */
  _submitPrompt(prompt) {
    const text = String(prompt || "").trim();
    if (!text) return;
    const slash = this._runSlashCommand(text);
    if (slash) return slash;
    return this._submitPrompts([text]);
  }

  /** Send prompts as one turn, or queue them behind the running answer. */
  _submitPrompts(prompts) {
    if (this._chatRequest) {
      this._promptQueue.push(...prompts);
      this._renderPromptQueue();
      return;
    }
    return this._sendChat(prompts);
  }

  /** After an answer: send everything queued meanwhile as one turn. */
  _drainPromptQueue() {
    if (this._chatRequest || this._promptQueue.length === 0) return;
    const prompts = this._promptQueue.splice(0);
    this._renderPromptQueue();
    this._sendChat(prompts);
  }

  /** Move the queued prompts into the input, in front of a draft. Returns false when none wait. */
  _unqueuePrompts() {
    if (this._promptQueue.length === 0) return false;
    const input = this.shadowRoot?.getElementById("prompt-input");
    const queued = this._promptQueue.splice(0);
    this._renderPromptQueue();
    if (input) {
      input.value = [...queued, input.value.trim()].filter(Boolean).join("\n");
      input.setSelectionRange(input.value.length, input.value.length);
      input.focus();
    }
    return true;
  }

  _removeQueuedPrompt(index) {
    this._promptQueue.splice(index, 1);
    this._renderPromptQueue();
  }

  /** Cancel the running answer (Esc, cancel button); queued prompts return to the input. */
  _cancelChat() {
    const req = this._chatRequest;
    if (!req) return false;
    const t = this._t || ((k) => k);
    this._unqueuePrompts();
    req.abort.abort(new DOMException(t("ai_request_cancelled"), "AbortError"));
    return true;
  }

  /**
   * A new chat context begins (reset, new/switched/deleted session): a running
   * answer and a pending compaction belong to the old one and are dropped, and
   * queued prompts go back to the input instead of into the new context.
   */
  _beginChatGeneration() {
    this._chatGen += 1;
    this._unqueuePrompts();
    const req = this._chatRequest;
    if (req) {
      this._chatRequest = null;
      req.abort.abort(new DOMException("chat context changed", "AbortError"));
      this._hideThinking();
    }
  }

  _renderPromptQueue() {
    const box = this.shadowRoot?.getElementById("prompt-queue");
    if (!box) return;
    const t = this._t || ((k) => k);
    box.replaceChildren();
    box.hidden = this._promptQueue.length === 0;
    this._promptQueue.forEach((text, index) => {
      const row = document.createElement("div");
      row.className = "queued-prompt";
      const msg = document.createElement("span");
      msg.className = "queued-prompt-text";
      msg.textContent = text;
      const badge = document.createElement("span");
      badge.className = "queued-prompt-badge";
      badge.textContent = t("queue_waiting");
      const remove = document.createElement("button");
      remove.className = "queued-prompt-remove";
      remove.textContent = "×";
      remove.title = t("queue_remove_title");
      remove.setAttribute("aria-label", t("queue_remove_title"));
      remove.addEventListener("click", () => this._removeQueuedPrompt(index));
      row.append(msg, badge, remove);
      box.appendChild(row);
    });
    if (this._promptQueue.length) {
      const hint = document.createElement("div");
      hint.className = "prompt-queue-hint";
      hint.textContent = t("queue_hint");
      box.appendChild(hint);
    }
  }

  // ── Prompt history (arrow-up recall) ────────────────────────────────

  /** Remember a prompt the user typed, locally at once and in the session on the server. */
  _recordPrompt(prompt) {
    const text = String(prompt || "").trim();
    if (!text) return;
    this._promptHistory = appendPrompt(this._promptHistory, text);
    if (!this._hass) return;
    const body = { prompt: text };
    if (this._activeSessionId) body.session_id = this._activeSessionId;
    // One append after the other, so the server keeps the typing order
    this._promptHistorySaving = (this._promptHistorySaving || Promise.resolve())
      .then(() => this._hass.callApi("POST", "kyber/history/prompts", body))
      .catch((err) => console.warn("[Kyber] prompt history append failed:", err));
  }

  /** Take over a session's stored prompt history, keeping prompts typed before it arrived. */
  _applyPromptHistory(stored) {
    let merged = Array.isArray(stored) ? stored.filter((p) => typeof p === "string") : [];
    for (const prompt of this._promptHistory) merged = appendPrompt(merged, prompt);
    this._promptHistory = merged.slice(-PROMPT_HISTORY_MAX);
    this._resetHistoryNav();
  }

  _resetHistoryNav() {
    this._historyNav = -1;
    this._historyDraft = "";
  }

  /**
   * ↑/↓ on the input. ↑ acts only with the caret on the first line and ↓ only on
   * the last, so multi-line text stays editable. Returns true when handled.
   */
  _onPromptHistoryKey(e, input) {
    const up = e.key === "ArrowUp";
    if (!up && e.key !== "ArrowDown") return false;
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
    if (input.selectionStart !== input.selectionEnd) return false;
    const value = input.value;
    const caret = input.selectionStart;
    const list = this._promptHistory;

    if (up) {
      if (value.slice(0, caret).includes("\n")) return false;
      if (this._historyNav === -1 && !value.trim() && this._unqueuePrompts()) {
        e.preventDefault();
        return true;
      }
      if (list.length === 0) return false;
      e.preventDefault();
      if (this._historyNav === -1) {
        this._historyDraft = value;
        this._historyNav = list.length;
      }
      if (this._historyNav === 0) return true;
      this._historyNav -= 1;
      this._setPromptValue(input, list[this._historyNav]);
      return true;
    }

    if (this._historyNav === -1 || value.slice(caret).includes("\n")) return false;
    e.preventDefault();
    this._historyNav += 1;
    if (this._historyNav >= list.length) {
      const draft = this._historyDraft;
      this._resetHistoryNav();
      this._setPromptValue(input, draft);
    } else {
      this._setPromptValue(input, list[this._historyNav]);
    }
    return true;
  }

  _setPromptValue(input, value) {
    input.value = value;
    input.setSelectionRange(value.length, value.length);
  }

  /** keydown on the prompt input: autocomplete first, then send, cancel and history. */
  _onPromptKeydown(e) {
    e.stopPropagation();
    const input = e.currentTarget || this.shadowRoot.getElementById("prompt-input");
    // Route arrow keys + Enter/Escape to autocomplete when list is open
    if (this._acItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this._acIndex = Math.min(this._acIndex + 1, this._acItems.length - 1);
        this._updateAcActive();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        this._acIndex = Math.max(this._acIndex - 1, 0);
        this._updateAcActive();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (this._acIndex >= 0) {
          const item = this._acItems[this._acIndex];
          const list = this.shadowRoot.getElementById("ac-list");
          const el = list?.querySelector(`[data-idx="${this._acIndex}"]`);
          this._applyAcItem(item.entity_id, el?.dataset.replaceAll === "true");
        } else {
          this._closeAc();
          this._askAI();
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeAc();
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const idx = this._acIndex >= 0 ? this._acIndex : 0;
        const item = this._acItems[idx];
        const list = this.shadowRoot.getElementById("ac-list");
        const el = list?.querySelector(`[data-idx="${idx}"]`);
        this._applyAcItem(item.entity_id, el?.dataset.replaceAll === "true");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this._askAI();
      return;
    }
    if (e.key === "Escape") {
      if (this._cancelChat()) e.preventDefault();
      return;
    }
    this._onPromptHistoryKey(e, input);
  }
};
