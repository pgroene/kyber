/**
 * Kyber — AI-powered Smart Home Assistant Panel
 *
 * A Home Assistant custom panel web component that provides:
 *   - Automation selector (loads from HA state machine)
 *   - CodeMirror 6 YAML editor with HA automation YAML
 *   - AI chat sidebar powered by the kyber backend
 *   - Apply suggestion and Save to HA buttons
 */

import {
  EditorState,
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  drawSelection,
  history,
  historyKeymap,
  defaultKeymap,
  indentWithTab,
  yaml,
  oneDark,
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
  foldGutter,
  autocompletion,
  closeBrackets,
} from "./codemirror-bundle.js";

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
import { STYLES } from "./src/styles.js?v=221";
import { getT } from "./src/i18n.js?v=13";
import { UtilsMixin } from "./src/utils-mixin.js?v=104";
import { SessionMixin } from "./src/session-mixin.js?v=91";
import { KnowledgeMixin } from "./src/knowledge-mixin.js?v=90";
import { DebugMixin } from "./src/debug-mixin.js?v=117";
import { SlashMixin } from "./src/slash-commands-mixin.js?v=100";
import { EditorMixin } from "./src/editor-mixin.js?v=220";
import { AIMixin } from "./src/ai-mixin.js?v=127";
import { PlanCardsMixin } from "./src/plan-cards-mixin.js?v=123";
import { PromptInputMixin } from "./src/prompt-input-mixin.js?v=1";

// ---------------------------------------------------------------------------
// Custom Element
// ---------------------------------------------------------------------------
class KyberPanel extends PromptInputMixin(AIMixin(PlanCardsMixin(SlashMixin(EditorMixin(DebugMixin(KnowledgeMixin(SessionMixin(UtilsMixin(HTMLElement))))))))) {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._editor = null;
    this._currentAutomationId = null;
    this._dirty = false;
    // Messages not yet compacted; all of them go to the AI with each request,
    // the backend's prompt budget drops the oldest when the window is too small.
    this._chatHistory = [];
    this._compactedSummary = "";
    // [CHANGE] records that left the history through compaction, word for word
    this._compactedChanges = [];
    // Compaction: fire when total chars > 12000 OR message count > 20
    // (keep the count below _CHAT_HISTORY_MAX_MESSAGES in session_and_storage.py).
    // Compact oldest whole-messages covering ~6000 chars (never split a message)
    this._COMPACT_SIZE_TRIGGER = 12000;
    this._COMPACT_COUNT_TRIGGER = 20;
    this._COMPACT_OLDEST_CHARS = 6000;
    // Keep in sync with _COMPACTED_CHANGES_MAX in session_and_storage.py
    this._COMPACTED_CHANGES_MAX = 20;
    // Autocomplete state
    this._acItems = [];
    this._acIndex = -1;
    this._acToken = "";
    // Prompt history of the session, recalled with Up/Down (prompt-input-mixin.js)
    this._promptHistory = [];
    this._historyNav = -1; // -1 = not browsing
    this._historyDraft = ""; // saves the current draft when browsing starts
    // The one running chat request ({abort, gen}) and the prompts typed meanwhile
    this._chatRequest = null;
    this._promptQueue = [];
    // Bumped by reset and session changes; results of an older generation are dropped
    this._chatGen = 0;
    // Autopilot mode — auto-executes proposals without user clicking Execute
    this._autopilot = false;
    // Editor mode: "automation" | "dashboard"
    this._editorMode = "automation";
    // Cached list of dashboards [{title, url_path, mode}] — fetched lazily
    this._dashboardList = null;
    // Cached list of custom Lovelace resource URLs — fetched lazily
    this._lovelaceResources = undefined;
    this._historyRestored = false;
    this._actionHistory = [];
    this._tokenUsage = { used: 0, budget: 0, pct: 0 };
    this._t = getT("en"); // overwritten in set hass() once language is known
    this._DEFAULT_GREETING = this._t("greeting");
  }

  // HA sets this property when hass state changes
  set hass(hass) {
    const wasAuthed = !!this._hass?.auth?.data?.access_token;
    this._hass = hass;
    // Update locale whenever hass is set (language may change at runtime)
    this._t = getT(hass?.language);
    if (!this._rendered) {
      this._DEFAULT_GREETING = this._t("greeting");
      this._render();
      // Run once after first render — auth is already present in normal HA flow
      if (hass?.auth?.data?.access_token) {
        this._loadMemoryCount();
        this._loadChatSettings();
        this._loadActionHistory();
        this._checkChatReviewQueue();
      }
    } else {
      // One load at a time: HA sets hass on every state change
      if (!this._historyRestored && !this._historyRestoring) this._restorePersistedHistory();
      if (!this._editorRestored && hass?.auth?.data?.access_token) {
        this._restoreEditorState().catch(() => {});
      }
      // Fallback: also trigger if auth somehow arrives after render
      if (!wasAuthed && hass?.auth?.data?.access_token) {
        this._loadMemoryCount();
        this._loadChatSettings();
        this._loadActionHistory();
        this._checkChatReviewQueue();
      }
      this._checkUpdateBadge();
      this._refreshEntityChips();
    }
  }

  set panel(panel) {
    // HA passes panel.config when registering via panel_custom.
    this._panelConfig = panel?.config || {};
    const nextMode = this._panelConfig.mode || this._mode || "chat";
    const prevMode = this._mode;
    this._mode = nextMode;
    if (this._rendered && prevMode !== nextMode) {
      void this._applyModeAndDebugFlag();
    }
  }

  connectedCallback() {
    // Block keyboard events at the shadow host so HA's global shortcuts don't fire while typing
    const stopKey = (e) => {
      console.log("[CopilotAssist] stopKey fired for", e.key, "stopping propagation");
      e.stopPropagation();
    };
    this.addEventListener("keydown", stopKey);
    this.addEventListener("keyup", stopKey);
    this.addEventListener("keypress", stopKey);
    // Mode is also derivable from URL path so it works even when set panel runs late
    if (!this._mode) {
      try {
        const path = window.location?.pathname || "";
        this._mode = path.startsWith("/kyber-debug") ? "debug" : "chat";
      } catch (e) { this._mode = "chat"; }
    }
    console.log("[CopilotAssist] connectedCallback - mode:", this._mode);
    if (!this._rendered) {
      this._render();
      return;
    }
    // A re-attached element starts with scrollTop 0: put the chat back where the user left it.
    // Until then a scroll event only reports that reset and must not overwrite the position.
    this._historyScrollRestorePending = true;
    requestAnimationFrame(() => this._restoreHistoryScroll());
    if (this._mode === "debug") {
      // HA reuses panel elements across navigation — re-fetch live backend data
      // so memory/last-turn/status are always fresh when the user arrives.
      this._renderDebugTab(this._debugTab || "memory");
    }
  }

  _render() {
    this._rendered = true;
    const shadow = this.shadowRoot;
    const t = this._t || ((k) => k);

    const style = document.createElement("style");
    style.textContent = STYLES;
    shadow.appendChild(style);

    shadow.innerHTML += `
      <div class="container" id="app-container">
        <div class="toolbar">
          <h2 class="brand-title">
            <img id="kyber-header-icon" class="brand-icon" src="/local/kyber/icon.png" alt="${t("panel_icon_alt")}">
            <span>Kyber</span>
          </h2>
          <span class="session-label" id="session-indicator"></span>
          <span class="context-badge" id="context-badge" title="${t("panel_context_badge_title")}"></span>
          <span class="narrator-progress" id="narrator-progress" hidden title="${t("panel_narrator_title")}"></span>
          <button class="memory-badge" id="memory-badge" title="${this._t("memory_badge_title")}">🧠 <span id="memory-count">…</span></button>
          <button class="token-badge" id="token-badge" title="${t("panel_token_badge_title")}">🪙 <span id="token-count">0</span></button>
          <button class="history-badge" id="btn-history-toggle" title="${t("panel_history_toggle_title")}">${t("panel_history_toggle")}</button>
          <button class="update-badge" id="update-badge" hidden title="${t("panel_update_badge_title")}">⬆️ <span id="update-badge-label">${this._t("update_badge")}</span></button>
          <button class="autopilot-badge" id="autopilot-badge" title="${t("panel_autopilot_title")}">${this._t("autopilot_badge")}</button>
          <span class="status-chip header-status" id="header-status" role="status"></span>
          <button class="btn-clear-history" id="btn-clear-history" title="${this._t("btn_clear_history")}">${this._t("btn_clear_history")}</button>
          <button class="btn-debug" id="btn-debug" title="${this._t("btn_debug_title")}">🐞</button>
        </div>
        <div class="chat-pane">
          <div id="warning-banner" class="warning-banner" style="display:none"><span id="warning-banner-text"></span><button id="warning-banner-close" title="${t("panel_dismiss")}">✕</button></div>
          <div id="explorer-banner" class="explorer-banner" style="display:none">🔍 <span id="explorer-banner-text">${this._t("exploring")}</span></div>
          <div id="chat-review-queue" class="chat-review-queue"></div>
          <div class="action-history-panel" id="action-history-panel" hidden>
            <div class="action-history-panel-header">
              <strong>${t("panel_history_header")}</strong>
              <button class="action-history-refresh" id="btn-history-refresh" title="${t("panel_history_refresh_title")}">↻</button>
            </div>
            <div class="action-history-list" id="action-history-list">
              <div class="action-history-empty">${t("ut_no_applied_actions")}</div>
            </div>
          </div>
          <div class="chat-history" id="chat-history">
            <div class="chat-message assistant">${this._DEFAULT_GREETING}</div>
          </div>
          <div class="prompt-queue" id="prompt-queue" hidden></div>
          <div class="chat-input-area" style="position:relative;">
            <div class="autocomplete-list" id="ac-list"></div>
            <textarea id="prompt-input" placeholder="${this._t("placeholder")}" rows="3"></textarea>
            <button class="btn-ask" id="btn-ask">${this._t("btn_ask")}</button>
          </div>
        </div>
        <div class="debug-pane" id="debug-pane" hidden>
          <div class="debug-header">
            <strong>${this._t("debug_title")}</strong>
            <nav class="debug-tabs">
              <button class="debug-tab active" data-debug-tab="memory">${this._t("debug_tab_memory")}</button>
              <button class="debug-tab" data-debug-tab="last_turn">${this._t("debug_tab_last")}</button>
              <button class="debug-tab" data-debug-tab="status">${this._t("debug_tab_status")}</button>
              <button class="debug-tab" data-debug-tab="logs">${this._t("debug_tab_logs")}</button>
              <button class="debug-tab" data-debug-tab="tests">${this._t("debug_tab_tests")}</button>
              <button class="debug-tab" data-debug-tab="mcp">${this._t("debug_tab_mcp")}</button>
            </nav>
            <button class="btn-debug-refresh" id="btn-debug-refresh" title="${t("panel_refresh")}">↻</button>
            <button class="btn-debug-close" id="btn-debug-close" title="${t("panel_back_to_chat")}">✕</button>
          </div>
          <div class="debug-body" id="debug-body"><em>${this._t("debug_loading")}</em></div>
        </div>
        <div class="sim-pane" id="sim-pane" hidden></div>
        <div class="editor-pane" id="editor-container">
          <div class="editor-head">
            <span class="editor-context-label" id="editor-context-label"></span>
            <span class="editor-draft">
              <button class="editor-draft-badge" id="editor-draft-badge" hidden title="${t("ed_draft_restored")}">${t("ed_draft_badge")}</button>
              <div class="editor-draft-pop" id="editor-draft-pop" hidden>
                <div>${t("ed_draft_restored")}</div>
                <button class="btn-discard-draft" id="btn-discard-draft">${t("ed_draft_discard")}</button>
              </div>
            </span>
            <span class="editor-title" id="editor-title">
              <select id="dashboard-select" class="dashboard-select" style="display:none"></select>
            </span>
            <button class="btn-close-editor" id="btn-close-editor" title="${t("btn_close_editor")}" aria-label="${t("btn_close_editor")}">✕</button>
          </div>
          <div class="editor-bar">
            <span class="status-chip editor-status" id="editor-status" role="status"></span>
            <button class="btn-edit-blueprint" id="btn-edit-blueprint" style="display:none" title="${t("panel_edit_blueprint_title")}">${t("panel_edit_blueprint")}</button>
            <button class="editor-tab-btn" id="btn-tab-test" title="${t("panel_test_title")}">${t("panel_test")}</button>
            <button class="btn-save" id="btn-save" disabled>${this._t("btn_save")}</button>
          </div>
        </div>
        <div class="memory-popover" id="memory-popover" hidden>
          <div class="memory-popover-header">${this._t("memory_popover_header")}</div>
          <div class="memory-popover-body" id="memory-popover-body"><em>${this._t("memory_popover_empty")}</em></div>
          <div class="memory-popover-footer"><button id="btn-memory-view-all">${this._t("memory_popover_view_all")}</button></div>
        </div>
      </div>
    `;

    this._bindEvents(shadow);
    this._restorePersistedHistory();
    this._updateTokenBadgeFromUsage(this._tokenUsage);
    this._applyModeAndDebugFlag();
  }

  async _applyModeAndDebugFlag() {
    const shadow = this.shadowRoot;
    const chat = shadow.querySelector(".chat-pane");
    const pane = shadow.getElementById("debug-pane");
    const closeBtn = shadow.getElementById("btn-debug-close");
    const isAdmin = !!this._hass?.user?.is_admin;

    // Standalone debug mode (/kyber-debug path)
    if (this._mode === "debug" && isAdmin) {
      if (chat) chat.classList.add("debug-standalone");
      const container = shadow.querySelector(".container");
      if (container) container.classList.add("debug-mode");
      if (pane) {
        pane.removeAttribute("hidden");
        pane.classList.remove("debug-pane--standalone");
      }
      if (closeBtn) closeBtn.style.display = "none";
      this._debugTab = this._debugTab || "memory";
    } else {
      if (chat) chat.classList.remove("debug-standalone");
      if (pane) pane.classList.remove("debug-pane--standalone");
      if (closeBtn) closeBtn.style.display = "";
    }

    const btnDebug = shadow.getElementById("btn-debug");
    const btnMemoryViewAll = shadow.getElementById("btn-memory-view-all");
    if (btnMemoryViewAll) btnMemoryViewAll.style.display = isAdmin ? "" : "none";
    if (!isAdmin) {
      if (btnDebug) btnDebug.style.display = "none";
      if (pane) pane.setAttribute("hidden", "");
      if (chat) chat.style.display = "";
      this._debugEnabled = false;
      this._loadMemoryCount();
      if (this._mode !== "debug") this._startStatusPolling();
      return;
    }

    if (btnDebug) btnDebug.style.display = "";
    this._debugEnabled = true;

    // Restore debug pane visibility immediately from localStorage (no async flash)
    if (this._mode !== "debug") {
      let savedOpen = null;
      try { savedOpen = localStorage.getItem("kyber_debug_open"); } catch (e) { /* test env */ }
      // Only auto-open if explicitly saved as "1"; default is closed on first visit
      const shouldOpen = savedOpen === "1";
      if (shouldOpen) {
        pane.removeAttribute("hidden");
        this._debugTab = this._debugTab || "last_turn";
        this._renderDebugTab(this._debugTab);
      } else {
        pane.setAttribute("hidden", "");
      }
    } else {
      this._renderDebugTab(this._debugTab || "memory");
    }

    this._loadMemoryCount();

    // Async: sync server-side setting (update localStorage for next time)
    try {
      const data = await this._hass.callApi("GET", "kyber/debug/mode");
      const serverEnabled = !!data.enabled;
      try {
        // Only override if user hasn't set a preference yet
        if (localStorage.getItem("kyber_debug_open") === null) {
          localStorage.setItem("kyber_debug_open", serverEnabled ? "1" : "0");
          if (serverEnabled && this._mode !== "debug") {
            pane.removeAttribute("hidden");
            this._debugTab = this._debugTab || "last_turn";
            this._renderDebugTab(this._debugTab);
          }
        }
      } catch (e) { /* localStorage unavailable */ }
    } catch (e) { /* API unavailable */ }

    if (this._mode !== "debug") this._startStatusPolling();
  }

  // HA may detach or hide the panel while a dialog (e.g. more-info from an entity chip) is
  // open; the history then loses its scroll position and jumps to the top. Remember the
  // last position the user saw and restore it once the history is visible again.
  _bindHistoryScrollMemory(shadow) {
    const history = shadow.getElementById("chat-history");
    if (!history) return;
    const visible = () => this.isConnected && history.clientHeight > 0;
    history.addEventListener("scroll", () => {
      if (!visible() || this._historyScrollRestorePending) return;
      this._historyScroll = {
        top: history.scrollTop,
        atBottom: history.scrollHeight - history.scrollTop - history.clientHeight < 4,
      };
    }, { passive: true });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => { if (visible()) this._restoreHistoryScroll(); }).observe(history);
    }
  }

  _restoreHistoryScroll() {
    const history = this.shadowRoot?.getElementById("chat-history");
    const saved = this._historyScroll;
    if (!history || history.clientHeight === 0) return;
    this._historyScrollRestorePending = false;
    if (saved) history.scrollTop = saved.atBottom ? history.scrollHeight : saved.top;
  }

  _bindEvents(shadow) {
    this._bindHistoryScrollMemory(shadow);
    shadow.getElementById("warning-banner-close").addEventListener("click", () => this._clearWarningBanner());

    shadow.getElementById("btn-save").addEventListener("click", () => {
      if (this._editorMode === "dashboard") {
        this._saveDashboard();
      } else if (this._editorMode === "blueprint") {
        this._saveBlueprintYaml();
      } else {
        this._saveAutomation();
      }
    });

    shadow.getElementById("btn-edit-blueprint").addEventListener("click", () => {
      if (this._currentBlueprintPath) this._openBlueprint(this._currentBlueprintPath);
    });

    shadow.getElementById("btn-close-editor").addEventListener("click", () => {
      this._closeEditor();
    });

    shadow.getElementById("editor-draft-badge").addEventListener("click", () => {
      this._toggleDraftPopover();
    });

    shadow.getElementById("btn-discard-draft").addEventListener("click", () => {
      this._discardEditorDraft();
    });

    shadow.getElementById("btn-tab-test").addEventListener("click", () => {
      const btn = this.shadowRoot.getElementById("btn-tab-test");
      if (btn && btn.classList.contains("active")) {
        this._showYamlTab();
      } else {
        this._showTestTab();
      }
    });


    shadow.getElementById("dashboard-select").addEventListener("change", (e) => {
      const urlPath = e.target.value === "__default__" ? null : e.target.value;
      const label = e.target.options[e.target.selectedIndex]?.textContent || "";
      this._setEditorContextLabel("dashboard", label);
      this._loadDashboard(urlPath);
    });

    shadow.getElementById("btn-ask").addEventListener("click", () => {
      this._askAI();
    });
    shadow.getElementById("btn-clear-history").addEventListener("click", () => {
      this._clearHistory();
    });
    shadow.getElementById("btn-debug").addEventListener("click", () => {
      if (this._mode === "debug") return;
      this._toggleDebugPane();
    });
    shadow.getElementById("btn-debug-close").addEventListener("click", () => this._toggleDebugPane(false));
    shadow.getElementById("btn-debug-refresh").addEventListener("click", () => this._renderDebugTab(this._debugTab || "memory"));
    shadow.getElementById("memory-badge").addEventListener("click", () => this._toggleMemoryPopover());
    shadow.getElementById("btn-history-toggle").addEventListener("click", () => this._toggleActionHistory());
    shadow.getElementById("btn-history-refresh").addEventListener("click", () => this._loadActionHistory());
    shadow.getElementById("autopilot-badge").addEventListener("click", () => {
      const t = this._t || ((k) => k);
      this._autopilot = !this._autopilot;
      this._updateAutopilotBadge();
      this._appendMessage(
        this._autopilot
          ? t("panel_autopilot_on")
          : t("panel_autopilot_off"),
        "assistant",
      );
    });
    shadow.getElementById("update-badge").addEventListener("click", (evt) => {
      evt.stopPropagation();
      // Remove any existing popover
      const existing = this.shadowRoot.getElementById("update-badge-popover");
      if (existing) { existing.remove(); return; }

      const badge = shadow.getElementById("update-badge");
      const installed = badge.dataset.installed || "";
      const latest    = badge.dataset.latest    || "";
      const t = this._t || ((k) => k);

      const pop = document.createElement("div");
      pop.id = "update-badge-popover";
      pop.innerHTML = `
        <div class="ubp-title">${installed && latest ? t("panel_update_title_versions", { installed, latest }) : t("panel_update_title")}</div>
        <button class="ubp-btn" id="ubp-update">${t("panel_update_btn")}</button>
        <button class="ubp-btn ubp-restart" id="ubp-update-restart">${this._escapeHtml(t("panel_update_restart_btn"))}</button>
      `;
      // Position below the badge
      const rect = badge.getBoundingClientRect();
      const panelRect = this.getBoundingClientRect();
      pop.style.top  = (rect.bottom - panelRect.top + 6) + "px";
      pop.style.left = (rect.left   - panelRect.left)    + "px";
      this.shadowRoot.appendChild(pop);

      pop.querySelector("#ubp-update").addEventListener("click", (e) => {
        e.stopPropagation(); pop.remove();
        this._handleSlashCommand("update", "");
      });
      pop.querySelector("#ubp-update-restart").addEventListener("click", (e) => {
        e.stopPropagation(); pop.remove();
        this._handleSlashCommand("update", "restart");
      });

      // Close on outside click
      const _close = (e) => {
        const path = e.composedPath ? e.composedPath() : [];
        if (!path.includes(pop)) { pop.remove(); document.removeEventListener("click", _close, true); }
      };
      document.addEventListener("click", _close, true);
    });
    shadow.getElementById("btn-memory-view-all").addEventListener("click", () => {
      this._closeMemoryPopover();
      // The /kyber-debug panel only exists while debug mode is on; the
      // embedded debug pane is always there for admins.
      this._openDebugTab("memory");
    });
    shadow.querySelectorAll(".debug-tab").forEach((b) => {
      b.addEventListener("click", () => this._selectDebugTab(b.getAttribute("data-debug-tab")));
    });

    shadow.getElementById("prompt-input").addEventListener("keydown", (e) => this._onPromptKeydown(e));

    shadow.getElementById("prompt-input").addEventListener("input", (e) => {
      this._resetHistoryNav(); // typing breaks history browsing
      this._onPromptInput(e.target);
    });

    shadow.getElementById("prompt-input").addEventListener("keyup", (e) => e.stopPropagation());
    shadow.getElementById("prompt-input").addEventListener("keypress", (e) => e.stopPropagation());

    // Close autocomplete when clicking outside
    shadow.addEventListener("mousedown", (e) => {
      const list = this.shadowRoot.getElementById("ac-list");
      if (list && !list.contains(e.target) && e.target.id !== "prompt-input") {
        this._closeAc();
      }
    });
  }

  _formatTokenCount(value) {
    const tokens = Math.max(0, Number(value) || 0);
    if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
    if (tokens >= 10_000) return `${Math.round(tokens / 1_000)}k`;
    if (tokens >= 1_000) return `${Math.round(tokens / 100) / 10}k`;
    return String(tokens);
  }

  _updateTokenBadgeFromUsage(tokenUsage) {
    const badge = this.shadowRoot?.getElementById("token-badge");
    const countEl = this.shadowRoot?.getElementById("token-count");
    if (!badge || !countEl) return;
    const usage = tokenUsage && typeof tokenUsage === "object"
      ? tokenUsage
      : { used: 0, budget: 0, pct: 0 };
    this._tokenUsage = usage;
    const used = Math.max(0, Number(usage.used) || 0);
    const budget = Math.max(0, Number(usage.budget) || 0);
    const pct = Math.max(0, Number(usage.pct) || 0);
    countEl.textContent = budget > 0
      ? `${this._formatTokenCount(used)}/${this._formatTokenCount(budget)}`
      : this._formatTokenCount(used);
    badge.classList.remove("token-badge--warning", "token-badge--danger");
    if (budget > 0 && pct >= 100) {
      badge.classList.add("token-badge--danger");
    } else if (budget > 0 && pct >= 80) {
      badge.classList.add("token-badge--warning");
    }
    const t = this._t || ((k) => k);
    badge.title = budget > 0
      ? t("panel_token_usage_budget", { used: used.toLocaleString(), budget: budget.toLocaleString(), pct })
      : t("panel_token_usage_nobudget", { used: used.toLocaleString() });
  }

  _startStatusPolling() {
    if (this._statusPollInterval) return;
    clearInterval(this._statusPollInterval);
    this._checkKyberStatus();
    this._statusPollInterval = setInterval(() => this._checkKyberStatus(), 5000);
  }

  async _checkKyberStatus() {
    if (!this._pollAllowed()) return;
    try {
      const resp = await this._hass.fetchWithAuth("/api/kyber/debug/status");
      if (this._noteAuthRejected(resp) || !resp.ok) return;
      const data = await resp.json();
      const t = this._t || ((k) => k);
      this._updateTokenBadgeFromUsage(data.token_usage || this._tokenUsage);
      const ep = data.explorer_progress || {};
      const status = ep.status || "idle";

      const narratorSpan = this.shadowRoot?.getElementById("narrator-progress");
      const banner = this.shadowRoot?.getElementById("explorer-banner");
      const bannerText = this.shadowRoot?.getElementById("explorer-banner-text");

      if (status === "narrator") {
        const done = ep.narrator_done ?? 0;
        const total = ep.narrator_total || 0;
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        if (narratorSpan) {
          narratorSpan.textContent = `${pct}%`;
          narratorSpan.removeAttribute("hidden");
        }
        if (banner && bannerText) {
          bannerText.textContent = t("panel_banner_narrator", { pct });
          banner.style.display = "";
          if (banner.firstChild) banner.firstChild.textContent = "✍️ ";
        }
      } else if (status === "deep_learning") {
        const done = ep.deep_done ?? 0;
        const total = ep.deep_total ?? 0;
        if (narratorSpan) {
          narratorSpan.textContent = `🧠 ${done}/${total}`;
          narratorSpan.removeAttribute("hidden");
        }
        if (banner && bannerText) {
          bannerText.textContent = ep.deep_current
            ? t("panel_banner_deep_current", { done, total, current: ep.deep_current })
            : t("panel_banner_deep", { done, total });
          banner.style.display = "";
          if (banner.firstChild) banner.firstChild.textContent = "🧠 ";
        }
      } else if (status === "phase1_summaries" || status === "phase2_entities" || status === "starting") {
        const done = ep.done ?? 0;
        const total = ep.total ?? 0;
        if (narratorSpan) {
          narratorSpan.textContent = `🔍 ${done}/${total}`;
          narratorSpan.removeAttribute("hidden");
        }
        if (banner && bannerText) {
          bannerText.textContent = t("panel_banner_exploring", { done, total });
          banner.style.display = "";
          if (banner.firstChild) banner.firstChild.textContent = "🔍 ";
        }
      } else {
        // idle / done / unknown — hide everything
        if (narratorSpan) narratorSpan.setAttribute("hidden", "");
        if (banner) banner.style.display = "none";
        // Self-stop when no active exploration
        clearInterval(this._statusPollInterval);
        this._statusPollInterval = null;
      }
    } catch (_e) {
      // Silently ignore polling errors
    }
  }

}

if (!customElements.get("kyber-panel")) {
  customElements.define("kyber-panel", KyberPanel);
}



