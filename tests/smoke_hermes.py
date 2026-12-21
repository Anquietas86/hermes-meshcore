"""Smoke test against a real hermes-agent checkout (run in CI).

Usage: HERMES_SOURCE_ROOT=/path/to/hermes-agent python3 tests/smoke_hermes.py

Registers the platform in Hermes's real registry (the same PlatformEntry
call PluginContext.register_platform makes, so unknown fields fail loudly),
then runs one adapter against the fake node using Hermes's real base class,
config and event types.
"""

import asyncio
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parent
HERMES = Path(os.environ["HERMES_SOURCE_ROOT"]).resolve()
sys.path.insert(0, str(HERMES))
sys.path.insert(1, str(TESTS))  # fakenode only; never the stubs

HOME = tempfile.mkdtemp(prefix="hermes-home-")
os.environ["HERMES_HOME"] = HOME

import fakenode as fn  # noqa: E402


def load_plugin():
    spec = importlib.util.spec_from_file_location("meshcore_platform", ROOT / "__init__.py",
                                                  submodule_search_locations=[str(ROOT)])
    module = importlib.util.module_from_spec(spec)
    sys.modules["meshcore_platform"] = module
    spec.loader.exec_module(module)
    return module


class Ctx:
    """Mirrors PluginContext.register_platform / register_tool closely enough to catch contract drift."""

    def __init__(self):
        self.tools = []
        self.hooks = {}

    def register_hook(self, hook_name, callback, *, hold_stream=False):
        from hermes_cli.plugins import VALID_HOOKS
        assert hook_name in VALID_HOOKS, hook_name
        self.hooks[hook_name] = callback

    def register_platform(self, name, label, adapter_factory, check_fn, validate_config=None,
                          required_env=None, install_hint="", **entry_kwargs):
        from gateway.platform_registry import PlatformEntry, platform_registry
        entry_kwargs.setdefault("plugin_name", "meshcore-platform")
        entry = PlatformEntry(name=name, label=label, adapter_factory=adapter_factory, check_fn=check_fn,
                              validate_config=validate_config, required_env=required_env or [],
                              install_hint=install_hint, source="plugin", **entry_kwargs)
        platform_registry.register(entry)

    def register_tool(self, name, toolset, schema, handler, check_fn=None, requires_env=None,
                      is_async=False, description="", emoji="", override=False):
        assert schema["name"] == name and is_async
        self.tools.append((name, toolset))


async def check_public_access(adapter, ctx, source) -> None:
    """Strangers must not get MCP servers, and the hook must veto anything off the allowlist."""
    from hermes_cli.tools_config import _get_platform_tools
    from gateway.session_context import clear_session_vars, set_session_vars
    access = sys.modules["meshcore_platform.access"]
    config = {"mcp_servers": {"homeassistant": {"command": "true"}},
              "platform_toolsets": {"meshcore": adapter.toolsets_for_source(source)}}
    enabled = _get_platform_tools(config, "meshcore")
    assert "homeassistant" not in enabled and "mcp-homeassistant" not in enabled, enabled
    assert "web" in enabled and "meshcore" in enabled, enabled

    adapter.settings.public_tools = ["web_search"]
    adapter._allowlist = None
    names = adapter.toolsets_for_source(source)
    assert access.PUBLIC_TOOLSET in names and "no_mcp" in names, names
    from toolsets import resolve_toolset
    assert resolve_toolset(access.PUBLIC_TOOLSET) == ["web_search"], resolve_toolset(access.PUBLIC_TOOLSET)
    enabled = _get_platform_tools({"platform_toolsets": {"meshcore": names}}, "meshcore")
    assert access.PUBLIC_TOOLSET in enabled, enabled
    # A picked MCP tool must bring its own server (and only that one) into the session.
    provenance = access.mcp_provenance()
    tool = "mcp__homeassistant__ha_get_state"
    provenance[tool] = "homeassistant"
    if provenance.get(tool) != "homeassistant":
        print("SKIP: this Hermes exposes no MCP tool->server map, so MCP filtering is untestable here")
        adapter.settings.public_tools = []
        adapter._allowlist = None
        return
    try:
        adapter.settings.public_tools = [tool]
        names = adapter.toolsets_for_source(source)
        assert "no_mcp" not in names and "mcp-homeassistant" in names, names
        config = {"mcp_servers": {"homeassistant": {"command": "true"}, "other": {"command": "true"}},
                  "platform_toolsets": {"meshcore": names}}
        enabled = _get_platform_tools(config, "meshcore")
        assert "homeassistant" in enabled and "other" not in enabled, enabled
    finally:
        provenance.pop(tool, None)
    adapter.settings.public_tools = []
    adapter._allowlist = None

    hook = ctx.hooks["pre_tool_call"]
    tokens = set_session_vars(platform="meshcore", chat_id=source.chat_id, chat_type=str(source.chat_type),
                              user_id=source.user_id)
    try:
        assert hook(tool_name="web_search", args={}) is None
        assert hook(tool_name="meshcore_contact", args={}) is None
        for tool in ("terminal", "meshcore_admin", "mcp_homeassistant_HassTurnOn", "web_extract"):
            verdict = hook(tool_name=tool, args={})
            assert verdict and verdict["action"] == "block" and verdict["message"], (tool, verdict)
    finally:
        clear_session_vars(tokens)
    tokens = set_session_vars(platform="telegram", chat_id="1", chat_type="dm", user_id="1")
    try:
        assert hook(tool_name="terminal", args={}) is None
    finally:
        clear_session_vars(tokens)


async def main() -> None:
    plugin = load_plugin()
    ctx = Ctx()
    plugin.register(ctx)
    assert [t[0] for t in ctx.tools] == ["meshcore_contact", "meshcore_nearby", "meshcore_admin"], ctx.tools
    assert "pre_tool_call" in ctx.hooks, ctx.hooks

    from gateway.config import Platform, PlatformConfig
    from gateway.platform_registry import platform_registry
    entry = platform_registry.get("meshcore")
    assert entry is not None and entry.standalone_sender_fn is not None
    assert entry.group_allowed_chats_env == "MESHCORE_GROUP_ALLOWED_CHATS"
    assert Platform("meshcore").value == "meshcore"
    from gateway.display_config import resolve_display_setting
    for key, expected in (("tool_progress", "off"), ("streaming", False), ("interim_assistant_messages", False),
                          ("long_running_notifications", False), ("busy_steer_ack_enabled", False)):
        value = resolve_display_setting({}, "meshcore", key)
        assert value == expected, f"display {key}={value!r}, expected {expected!r}"

    node = await fn.FakeNode().start()
    os.environ.update(MESHCORE_HOST="127.0.0.1", MESHCORE_PORT=str(node.port), MESHCORE_MONITOR_CHANNELS="1",
                      MESHCORE_ADMIN_NODES=fn.FakeNode.ALICE, MESHCORE_ADVERT_ON_START="false")
    adapter = entry.adapter_factory(PlatformConfig(enabled=True, extra={}))
    events = []

    async def capture(event):
        events.append(event)
    adapter.handle_message = capture

    assert await adapter.connect(), getattr(adapter, "fatal_error_message", "connect failed")
    try:
        await node.deliver(0x10, fn.contact_msg_body(fn.FakeNode.BOB[:12], "hello: mesh"))
        for _ in range(100):
            if events:
                break
            await asyncio.sleep(0.02)
        assert events, "DM was not dispatched"
        event = events[0]
        assert event.text == "hello: mesh", event.text
        assert event.source.chat_id == "dm:" + fn.FakeNode.BOB[:12]
        public = adapter.toolsets_for_source(event.source)
        assert public == ["meshcore", "web", "no_mcp"], public
        from toolsets import TOOLSETS
        assert "web" in TOOLSETS, "Hermes no longer has a 'web' toolset"
        await check_public_access(adapter, ctx, event.source)
        # The gateway's admission check refuses events it can't persist ("Hermes refused this
        # message (invalid_params)"). Run the same per-event checks it runs.
        try:
            from gateway import session_envelope as envelope
        except ImportError:
            envelope = None
        if envelope is not None and hasattr(envelope, "_native_metadata"):
            assert envelope._native_metadata(event) is not None, f"metadata refused: {event.metadata!r}"
        for name in ("channel_prompt", "channel_context"):
            value = getattr(event, name, None)
            assert value is None or isinstance(value, str), name
        result = await adapter.send(event.source.chat_id, "hi back")
        assert result.success, result.error
        result = await adapter.query_remote("Hilltop RPT", "status")
        assert result["success"], result
    finally:
        await adapter.disconnect()
        await node.stop()
    print("smoke test passed against", HERMES)


if __name__ == "__main__":
    asyncio.run(main())
