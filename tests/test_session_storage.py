"""Unit tests for session and storage helpers in http_api.py.

Covers:
  - _new_session_id
  - _migrate_user_to_sessions
  - _get_active_session
  - _sanitize_history
  - _sanitize_summary
"""
from __future__ import annotations

import sys
import types
from pathlib import Path

# ── HA + aiohttp stubs ────────────────────────────────────────────────────────
_STUBS = [
    "homeassistant", "homeassistant.core", "homeassistant.components",
    "homeassistant.components.http", "homeassistant.helpers",
    "homeassistant.helpers.storage", "homeassistant.helpers.entity_registry",
    "homeassistant.helpers.area_registry", "homeassistant.helpers.device_registry",
    "homeassistant.helpers.label_registry", "homeassistant.helpers.template",
    "homeassistant.const", "homeassistant.exceptions",
    "homeassistant.util", "homeassistant.util.dt",
    "homeassistant.config", "homeassistant.loader",
    "aiohttp", "aiohttp.web",
]
for _m in _STUBS:
    sys.modules.setdefault(_m, types.ModuleType(_m))
sys.modules["aiohttp"].web = types.ModuleType("aiohttp.web")


class _Stub:
    pass


sys.modules["homeassistant.components.http"].HomeAssistantView = _Stub
sys.modules["homeassistant.core"].HomeAssistant = _Stub
sys.modules["homeassistant.core"].callback = lambda f: f
sys.modules["homeassistant.helpers.storage"].Store = _Stub
sys.modules["homeassistant.exceptions"].HomeAssistantError = type("HomeAssistantError", (Exception,), {})
sys.modules["homeassistant.helpers"].area_registry = sys.modules["homeassistant.helpers.area_registry"]
sys.modules["homeassistant.helpers"].entity_registry = sys.modules["homeassistant.helpers.entity_registry"]
sys.modules["homeassistant.helpers"].label_registry = sys.modules["homeassistant.helpers.label_registry"]
sys.modules["homeassistant.helpers"].device_registry = sys.modules["homeassistant.helpers.device_registry"]
for _r in ("entity_registry", "area_registry", "device_registry", "label_registry"):
    sys.modules[f"homeassistant.helpers.{_r}"].async_get = lambda *a, **k: None
sys.modules.setdefault("homeassistant.components.ai_task", types.ModuleType("homeassistant.components.ai_task"))

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import importlib.util  # noqa: E402

_pkg_cc = types.ModuleType("custom_components")
_pkg_cc.__path__ = [str(ROOT / "custom_components")]
sys.modules.setdefault("custom_components", _pkg_cc)

_pkg_kyber = types.ModuleType("custom_components.kyber")
_pkg_kyber.__path__ = [str(ROOT / "custom_components" / "kyber")]
sys.modules["custom_components.kyber"] = _pkg_kyber


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


_load("custom_components.kyber.const", ROOT / "custom_components" / "kyber" / "const.py")
_load("custom_components.kyber.knowledge", ROOT / "custom_components" / "kyber" / "knowledge.py")
_load("custom_components.kyber.analyzer", ROOT / "custom_components" / "kyber" / "analyzer.py")
_load("custom_components.kyber.source", ROOT / "custom_components" / "kyber" / "source.py")
http_api = _load("custom_components.kyber.http_api", ROOT / "custom_components" / "kyber" / "http_api.py")
session_and_storage = _load(
    "custom_components.kyber.session_and_storage",
    ROOT / "custom_components" / "kyber" / "session_and_storage.py",
)

_new_session_id = http_api._new_session_id
_migrate_user_to_sessions = http_api._migrate_user_to_sessions
_get_active_session = http_api._get_active_session
_sanitize_history = http_api._sanitize_history
_sanitize_summary = http_api._sanitize_summary


# ── _new_session_id ───────────────────────────────────────────────────────────

class TestNewSessionId:
    def test_returns_string(self):
        sid = _new_session_id()
        assert isinstance(sid, str)

    def test_non_empty(self):
        assert len(_new_session_id()) > 0

    def test_unique(self):
        ids = {_new_session_id() for _ in range(20)}
        assert len(ids) == 20, "Expected all unique session IDs"

    def test_alphanumeric(self):
        sid = _new_session_id()
        assert sid.isalnum(), f"Expected alphanumeric, got: {sid!r}"


# ── _migrate_user_to_sessions ─────────────────────────────────────────────────

class TestMigrateUserToSessions:
    def test_already_migrated_unchanged(self):
        data = {"sessions": {"abc": {"name": "S1", "history": []}}, "active_session": "abc"}
        result = _migrate_user_to_sessions(data)
        assert result is data

    def test_migrates_old_format(self):
        old = {
            "history": [{"role": "user", "content": "hi"}],
            "compacted_summary": "previous context",
        }
        result = _migrate_user_to_sessions(old)
        assert "sessions" in result
        assert "active_session" in result
        sid = result["active_session"]
        session = result["sessions"][sid]
        assert session["history"] == [{"role": "user", "content": "hi"}]
        assert session["compacted_summary"] == "previous context"
        assert session["name"] == "Session 1"

    def test_empty_old_format(self):
        result = _migrate_user_to_sessions({})
        assert "sessions" in result
        sid = result["active_session"]
        assert result["sessions"][sid]["history"] == []
        assert result["sessions"][sid]["compacted_summary"] == ""


# ── _get_active_session ───────────────────────────────────────────────────────

class TestGetActiveSession:
    def test_returns_active_session(self):
        sid = "abc123"
        session_data = {"name": "Test", "history": [], "compacted_summary": ""}
        user_data = {"sessions": {sid: session_data}, "active_session": sid}
        got_sid, got_session = _get_active_session(user_data)
        assert got_sid == sid
        assert got_session is session_data

    def test_falls_back_to_first_session_when_active_missing(self):
        sid = "abc123"
        session_data = {"name": "Test", "history": []}
        user_data = {"sessions": {sid: session_data}, "active_session": "nonexistent"}
        got_sid, got_session = _get_active_session(user_data)
        assert got_sid == sid
        assert got_session is session_data
        assert user_data["active_session"] == sid

    def test_creates_new_session_when_empty(self):
        user_data: dict = {}
        got_sid, got_session = _get_active_session(user_data)
        assert got_sid
        assert got_session["name"] == "Session 1"
        assert got_session["history"] == []
        assert user_data["active_session"] == got_sid
        assert got_sid in user_data["sessions"]


# ── _sanitize_history ─────────────────────────────────────────────────────────

class TestSanitizeHistory:
    def test_empty_list(self):
        assert _sanitize_history([]) == []

    def test_non_list_returns_empty(self):
        assert _sanitize_history(None) == []
        assert _sanitize_history("not a list") == []
        assert _sanitize_history(42) == []

    def test_filters_empty_content(self):
        msgs = [
            {"role": "user", "content": "hello"},
            {"role": "assistant", "content": ""},
            {"role": "user", "content": "   "},
        ]
        result = _sanitize_history(msgs)
        assert len(result) == 1
        assert result[0]["content"] == "hello"

    def test_normalizes_roles(self):
        msgs = [
            {"role": "user", "content": "hi"},
            {"role": "assistant", "content": "hello"},
            {"role": "system", "content": "unexpected"},  # non-user → assistant
        ]
        result = _sanitize_history(msgs)
        assert result[0]["role"] == "user"
        assert result[1]["role"] == "assistant"
        assert result[2]["role"] == "assistant"

    def test_truncates_long_messages(self):
        long_content = "x" * 100_000
        msgs = [{"role": "user", "content": long_content}]
        result = _sanitize_history(msgs)
        assert len(result[0]["content"]) < 100_000

    def test_keeps_last_n_messages(self):
        msgs = [{"role": "user", "content": f"msg{i}"} for i in range(300)]
        result = _sanitize_history(msgs)
        # Should be bounded — not all 300
        assert len(result) <= 200
        # Should keep the last messages
        assert result[-1]["content"] == "msg299"

    def test_skips_non_dict_items(self):
        msgs = [{"role": "user", "content": "hi"}, "not a dict", 42, None]
        result = _sanitize_history(msgs)
        assert len(result) == 1

    def test_preserves_meta_history_entry_id(self):
        msgs = [
            {"role": "assistant", "content": "[CHANGE] lights off", "meta": {"history_entry_id": "abc-123"}},
        ]
        result = _sanitize_history(msgs)
        assert result[0]["meta"] == {"history_entry_id": "abc-123"}

    def test_strips_meta_without_history_entry_id(self):
        msgs = [
            {"role": "user", "content": "hi", "meta": {"unrelated": "value"}},
        ]
        result = _sanitize_history(msgs)
        assert "meta" not in result[0]

    def test_strips_non_string_history_entry_id(self):
        msgs = [
            {"role": "assistant", "content": "msg", "meta": {"history_entry_id": 12345}},
        ]
        result = _sanitize_history(msgs)
        assert "meta" not in result[0]

    def test_strips_meta_that_is_not_a_dict(self):
        msgs = [
            {"role": "user", "content": "hi", "meta": "not-a-dict"},
        ]
        result = _sanitize_history(msgs)
        assert "meta" not in result[0]

    def test_meta_not_added_when_absent(self):
        msgs = [{"role": "user", "content": "hello"}]
        result = _sanitize_history(msgs)
        assert "meta" not in result[0]

    def test_meta_history_entry_id_only_field_preserved(self):
        """Extra keys in meta are NOT preserved — only history_entry_id."""
        msgs = [
            {"role": "assistant", "content": "msg", "meta": {"history_entry_id": "x1", "other": "data"}},
        ]
        result = _sanitize_history(msgs)
        assert result[0]["meta"] == {"history_entry_id": "x1"}
        assert "other" not in result[0]["meta"]


# ── meta.render: cards of an AI reply survive a page reload ──────────────────

_PLAN = {"summary": "Turn on", "actions": [{"type": "call_service", "entity_id": "light.k"}]}


def _render_of(render):
    result = _sanitize_history([{"role": "assistant", "content": "msg", "meta": {"render": render}}])
    return result[0].get("meta", {}).get("render")


class TestSanitizeRender:
    def test_keeps_known_card_fields(self):
        render = {
            "plan": _PLAN,
            "yaml_blocks": ["alias: x"],
            "clarify": {"question": "Which?", "options": ["A", "B"]},
            "learned_fact": {"summary": "'a' → 'b'"},
            "knowledge_used": ["k1", 7],
            "status": {"plan": "done"},
        }
        assert _render_of(render) == render

    def test_drops_unknown_fields_and_wrong_types(self):
        render = {
            "plan": "not a dict",
            "yaml_blocks": ["ok", 3, None],
            "clarify": ["not", "a", "dict"],
            "knowledge_used": [True, {"x": 1}, "k1"],
            "extra": "dropped",
        }
        assert _render_of(render) == {"yaml_blocks": ["ok"], "knowledge_used": ["k1"]}

    def test_status_is_whitelisted(self):
        render = {"plan": _PLAN, "status": {"plan": "dismissed", "clarify": "bogus", "other": "done"}}
        assert _render_of(render) == {"plan": _PLAN, "status": {"plan": "dismissed"}}

    def test_status_alone_is_no_render(self):
        assert _render_of({"status": {"plan": "done"}}) is None

    def test_oversized_payload_is_dropped(self):
        render = {"yaml_blocks": ["x" * (session_and_storage._CHAT_RENDER_MAX_CHARS + 10)]}
        assert _render_of(render) is None

    def test_render_and_history_entry_id_coexist(self):
        msgs = [{"role": "assistant", "content": "m", "meta": {"history_entry_id": "e1", "render": {"plan": _PLAN}}}]
        assert _sanitize_history(msgs)[0]["meta"] == {"history_entry_id": "e1", "render": {"plan": _PLAN}}

    def test_non_dict_render_is_ignored(self):
        msgs = [{"role": "assistant", "content": "m", "meta": {"render": "nope"}}]
        assert "meta" not in _sanitize_history(msgs)[0]


# ── _sanitize_summary ─────────────────────────────────────────────────────────

class TestSanitizeSummary:
    def test_returns_string(self):
        assert isinstance(_sanitize_summary("hello"), str)

    def test_none_returns_empty(self):
        assert _sanitize_summary(None) == ""

    def test_strips_whitespace(self):
        assert _sanitize_summary("  hello  ") == "hello"

    def test_truncates_long_summary(self):
        long = "x" * 1_000_000
        result = _sanitize_summary(long)
        assert len(result) < 1_000_000


# ── _async_load_chat_store migration error handling (#114) ───────────────────

import asyncio  # noqa: E402
from unittest.mock import AsyncMock, MagicMock, patch  # noqa: E402


def _run(coro):
    return asyncio.get_event_loop().run_until_complete(coro)


class TestAsyncLoadChatStoreMigration:
    """Migration error handling: save failure must NOT propagate (#114)."""

    def _make_hass(self):
        hass = MagicMock()
        hass.data = {}  # use a real dict so _get_or_create_store can store/retrieve values
        return hass

    def test_migration_save_failure_does_not_raise(self):
        """When persisting the migrated store fails, no exception should propagate."""
        hass = self._make_hass()
        old_data = {
            "users": {
                "user1": {
                    "history": [{"role": "user", "content": "hi"}],
                    "compacted_summary": "ctx",
                }
            }
        }

        class FakeStore:
            def __init__(self, *a, **k): pass
            async def async_load(self): return old_data
            async def async_save(self, data): raise OSError("disk full")

        with patch.object(session_and_storage, "Store", FakeStore):
            # Must complete without raising
            result = _run(session_and_storage._async_load_chat_store(hass))

        # After failed save, data is rolled back to the unmigrated format
        assert "users" in result
        assert "history" in result["users"]["user1"]

    def test_migration_save_failure_rolls_back_in_memory(self):
        """Failed save must roll back in-memory state to original format."""
        hass = self._make_hass()
        old_data = {
            "users": {
                "u1": {"history": [], "compacted_summary": ""},
                "u2": {"history": [{"role": "user", "content": "test"}], "compacted_summary": "x"},
            }
        }

        class FakeStore:
            def __init__(self, *a, **k): pass
            async def async_load(self):
                import copy
                return copy.deepcopy(old_data)
            async def async_save(self, data): raise RuntimeError("no space")

        with patch.object(session_and_storage, "Store", FakeStore):
            result = _run(session_and_storage._async_load_chat_store(hass))

        # Both users should be rolled back to old format
        for uid in ("u1", "u2"):
            assert "history" in result["users"][uid], f"{uid} not rolled back"
            assert "sessions" not in result["users"][uid], f"{uid} has sessions after rollback"

    def test_migration_save_success(self):
        """When save succeeds, the migrated sessions format is returned."""
        hass = self._make_hass()
        old_data = {
            "users": {
                "u1": {
                    "history": [{"role": "user", "content": "hello"}],
                    "compacted_summary": "",
                }
            }
        }

        class FakeStore:
            def __init__(self, *a, **k): pass
            async def async_load(self):
                import copy
                return copy.deepcopy(old_data)
            async def async_save(self, data): pass

        with patch.object(session_and_storage, "Store", FakeStore):
            result = _run(session_and_storage._async_load_chat_store(hass))

        # After successful save, sessions format is active
        u1 = result["users"]["u1"]
        assert "sessions" in u1
        assert "active_session" in u1
        assert "history" not in u1

    def test_no_migration_when_already_sessions_format(self):
        """Data already in sessions format should not trigger a save."""
        hass = self._make_hass()
        sid = "existing-sid"
        data = {
            "users": {
                "u1": {
                    "sessions": {sid: {"name": "S1", "history": [], "compacted_summary": ""}},
                    "active_session": sid,
                }
            }
        }
        save_called = []

        class FakeStore:
            def __init__(self, *a, **k): pass
            async def async_load(self):
                import copy
                return copy.deepcopy(data)
            async def async_save(self, d): save_called.append(d)

        with patch.object(session_and_storage, "Store", FakeStore):
            _run(session_and_storage._async_load_chat_store(hass))

        assert not save_called, "save should not be called when no migration needed"


# ── Prompt history (arrow-up recall) ──────────────────────────────────────────

class TestSanitizePrompts:
    def test_keeps_strings_newest_last(self):
        assert session_and_storage._sanitize_prompts(["a", " b "]) == ["a", "b"]

    def test_drops_non_strings_and_empty(self):
        assert session_and_storage._sanitize_prompts(["a", 3, None, "  ", {"x": 1}]) == ["a"]

    def test_collapses_direct_repeats_only(self):
        assert session_and_storage._sanitize_prompts(["a", "a", "b", "a"]) == ["a", "b", "a"]

    def test_caps_to_newest(self):
        many = [f"p{i}" for i in range(session_and_storage._PROMPT_HISTORY_MAX + 5)]
        result = session_and_storage._sanitize_prompts(many)
        assert len(result) == session_and_storage._PROMPT_HISTORY_MAX
        assert result[-1] == many[-1]

    def test_truncates_long_prompts(self):
        result = session_and_storage._sanitize_prompts(["x" * (session_and_storage._PROMPT_MAX_CHARS + 10)])
        assert len(result[0]) == session_and_storage._PROMPT_MAX_CHARS

    def test_non_list_gives_empty(self):
        assert session_and_storage._sanitize_prompts("abc") == []

    def test_append_skips_direct_repeat(self):
        assert session_and_storage._append_prompt(["a", "b"], "b") == ["a", "b"]
        assert session_and_storage._append_prompt(None, "a") == ["a"]


class TestCompactedChanges:
    def test_keeps_newest_within_cap(self):
        many = [f"[CHANGE] {i}" for i in range(session_and_storage._COMPACTED_CHANGES_MAX + 3)]
        result = session_and_storage._sanitize_changes(many)
        assert len(result) == session_and_storage._COMPACTED_CHANGES_MAX
        assert result[-1] == many[-1]

    def test_truncates_and_filters(self):
        long = "[CHANGE] " + "x" * (session_and_storage._CHANGE_MAX_CHARS + 50)
        assert session_and_storage._sanitize_changes([long, None, ""]) == [long[: session_and_storage._CHANGE_MAX_CHARS]]
        assert session_and_storage._sanitize_changes("nope") == []

    def test_history_cap_stays_above_the_panel_compaction_trigger(self):
        """The panel compacts above 20 messages; the store must not cut before that."""
        assert session_and_storage._CHAT_HISTORY_MAX_MESSAGES > 20
        msgs = [{"role": "user", "content": f"m{i}"} for i in range(30)]
        assert len(session_and_storage._sanitize_history(msgs)) == 30


class TestResolveSession:
    def _user(self):
        return {"active_session": "s1", "sessions": {"s1": {"name": "A"}, "s2": {"name": "B"}}}

    def test_named_session(self):
        sid, session = session_and_storage._resolve_session(self._user(), "s2")
        assert sid == "s2" and session["name"] == "B"

    def test_active_when_none_named(self):
        sid, _session = session_and_storage._resolve_session(self._user(), None)
        assert sid == "s1"

    def test_unknown_named_session_is_none_not_active(self):
        assert session_and_storage._resolve_session(self._user(), "gone") is None


class _MemoryStore:
    """Store double that yields between load and save, like real disk I/O."""

    data: dict = {"users": {}}

    def __init__(self, *a, **k):
        pass

    async def async_load(self):
        import copy
        await asyncio.sleep(0)
        return copy.deepcopy(_MemoryStore.data)

    async def async_save(self, data):
        import copy
        await asyncio.sleep(0)
        _MemoryStore.data = copy.deepcopy(data)


def _store_with_sessions():
    """Two sessions for user u1, s1 active, s2 with one stored prompt."""
    _MemoryStore.data = {"users": {"u1": {
        "active_session": "s1",
        "sessions": {
            "s1": {"name": "A", "history": [], "compacted_summary": ""},
            "s2": {"name": "B", "history": [], "compacted_summary": "", "prompts": ["old"]},
        },
    }}}
    hass = MagicMock()
    hass.data = {}  # real dict so _get_or_create_store can keep store and lock
    return hass


class TestUpdateUserChat:
    def test_concurrent_updates_both_survive(self):
        """Two saves into different sessions arrive together; neither may be lost."""
        hass = _store_with_sessions()

        def save_s1(user_data):
            user_data["sessions"]["s1"]["history"] = [{"role": "user", "content": "hi"}]

        def save_s2(user_data):
            user_data["sessions"]["s2"]["compacted_summary"] = "earlier"

        async def both():
            await asyncio.gather(
                session_and_storage._async_update_user_chat(hass, "u1", save_s1),
                session_and_storage._async_update_user_chat(hass, "u1", save_s2),
            )

        with patch.object(session_and_storage, "Store", _MemoryStore):
            _run(both())

        sessions = _MemoryStore.data["users"]["u1"]["sessions"]
        assert sessions["s1"]["history"] == [{"role": "user", "content": "hi"}]
        assert sessions["s2"]["compacted_summary"] == "earlier"

    def test_history_save_and_prompt_append_both_survive(self):
        """The panel saves the history and appends the prompt on the same send."""
        hass = _store_with_sessions()

        def save_history(user_data):
            user_data["sessions"]["s1"]["history"] = [{"role": "user", "content": "hi"}]

        def append_prompt(user_data):
            s = user_data["sessions"]["s1"]
            s["prompts"] = session_and_storage._append_prompt(s.get("prompts"), "hi")

        async def both():
            await asyncio.gather(
                session_and_storage._async_update_user_chat(hass, "u1", save_history),
                session_and_storage._async_update_user_chat(hass, "u1", append_prompt),
            )

        with patch.object(session_and_storage, "Store", _MemoryStore):
            _run(both())

        session = _MemoryStore.data["users"]["u1"]["sessions"]["s1"]
        assert session["history"] == [{"role": "user", "content": "hi"}]
        assert session["prompts"] == ["hi"]

    def test_new_user_gets_sessions_format(self):
        hass = _store_with_sessions()
        with patch.object(session_and_storage, "Store", _MemoryStore):
            sid = _run(session_and_storage._async_update_user_chat(
                hass, "u2", lambda ud: session_and_storage._get_active_session(ud)[0]
            ))
        assert sid in _MemoryStore.data["users"]["u2"]["sessions"]


class _Request:
    def __init__(self, hass, body, query=None):
        self.app = {"hass": hass}
        self._body = body
        self.query = query or {}
        self._user = MagicMock(id="u1")

    def get(self, key, default=None):
        return self._user if key == "hass_user" else default

    async def json(self):
        return self._body


def _view(cls):
    """View instance whose json helpers return (status, payload) for asserting."""
    view = cls()
    view.json = lambda data, status_code=200: (status_code, data)
    view.json_message = lambda msg, status_code=200: (status_code, {"message": msg})
    return view


class TestPromptHistoryView:
    def test_appends_to_named_session(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberPromptHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            status, body = _run(view.post(_Request(hass, {"prompt": " new ", "session_id": "s2"})))
        assert status == 200 and body["count"] == 2
        assert _MemoryStore.data["users"]["u1"]["sessions"]["s2"]["prompts"] == ["old", "new"]

    def test_defaults_to_active_session(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberPromptHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            _run(view.post(_Request(hass, {"prompt": "/help"})))
        assert _MemoryStore.data["users"]["u1"]["sessions"]["s1"]["prompts"] == ["/help"]

    def test_unknown_session_is_404(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberPromptHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            status, _ = _run(view.post(_Request(hass, {"prompt": "x", "session_id": "gone"})))
        assert status == 404
        assert "prompts" not in _MemoryStore.data["users"]["u1"]["sessions"]["s1"]

    def test_empty_prompt_is_400(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberPromptHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            status, _ = _run(view.post(_Request(hass, {"prompt": "  "})))
        assert status == 400


class TestHistoryViewSessions:
    def test_clear_named_session_only(self):
        hass = _store_with_sessions()
        sessions = _MemoryStore.data["users"]["u1"]["sessions"]
        sessions["s1"]["history"] = [{"role": "user", "content": "keep"}]
        sessions["s2"]["history"] = [{"role": "user", "content": "q"}]
        view = _view(session_and_storage.KyberHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            status, _ = _run(view.delete(_Request(hass, None, {"session_id": "s2"})))
        sessions = _MemoryStore.data["users"]["u1"]["sessions"]
        assert status == 200
        assert sessions["s2"]["history"] == []
        assert sessions["s1"]["history"] == [{"role": "user", "content": "keep"}]

    def test_get_returns_prompts_of_active_session(self):
        hass = _store_with_sessions()
        _MemoryStore.data["users"]["u1"]["active_session"] = "s2"
        view = _view(session_and_storage.KyberHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            _status, body = _run(view.get(_Request(hass, None)))
        assert body["prompts"] == ["old"]

    def test_clear_keeps_prompts(self):
        hass = _store_with_sessions()
        _MemoryStore.data["users"]["u1"]["sessions"]["s2"]["history"] = [{"role": "user", "content": "q"}]
        view = _view(session_and_storage.KyberHistoryView)
        with patch.object(session_and_storage, "Store", _MemoryStore):
            status, _ = _run(view.delete(_Request(hass, None, {"session_id": "s2"})))
        s2 = _MemoryStore.data["users"]["u1"]["sessions"]["s2"]
        assert status == 200
        assert s2["history"] == [] and s2["prompts"] == ["old"]

    def test_save_goes_to_named_session_not_active(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberHistoryView)
        body = {"history": [{"role": "user", "content": "late"}], "compacted_summary": "", "session_id": "s2"}
        with patch.object(session_and_storage, "Store", _MemoryStore):
            _run(view.post(_Request(hass, body)))
        sessions = _MemoryStore.data["users"]["u1"]["sessions"]
        assert sessions["s2"]["history"][0]["content"] == "late"
        assert sessions["s1"]["history"] == []

    def test_compacted_changes_round_trip_and_reset(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberHistoryView)
        body = {"history": [], "compacted_changes": ["[CHANGE] a", 5, "  ", "[CHANGE] b"]}
        with patch.object(session_and_storage, "Store", _MemoryStore):
            _run(view.post(_Request(hass, body)))
            _status, got = _run(view.get(_Request(hass, None)))
            assert got["compacted_changes"] == ["[CHANGE] a", "[CHANGE] b"]
            _run(view.delete(_Request(hass, None)))
            _status, got = _run(view.get(_Request(hass, None)))
        assert got["compacted_changes"] == []

    def test_save_for_deleted_session_is_404(self):
        hass = _store_with_sessions()
        view = _view(session_and_storage.KyberHistoryView)
        body = {"history": [{"role": "user", "content": "late"}], "session_id": "gone"}
        with patch.object(session_and_storage, "Store", _MemoryStore):
            status, _ = _run(view.post(_Request(hass, body)))
        assert status == 404
        assert _MemoryStore.data["users"]["u1"]["sessions"]["s1"]["history"] == []
