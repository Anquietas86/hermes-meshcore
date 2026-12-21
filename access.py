"""Which tools non-admin MeshCore senders may use, and enforcement of that.

Two layers:

1. ``toolsets_for_source`` (in the adapter) tells Hermes which toolsets a
   public sender gets. Hermes adds every enabled MCP server and every plugin
   toolset to such a list unless told otherwise, so that list alone is not a
   boundary.
2. A ``pre_tool_call`` hook vetoes any tool call in a non-admin MeshCore
   session whose tool is not on the public allowlist. This holds whatever
   Hermes enabled.

The operator picks extra individual tools (``MESHCORE_PUBLIC_TOOLS``) from a
catalog of what the gateway can offer, which the dashboard shows. Hermes
internals used here (tool registry, MCP read-only hints, runtime toolsets)
are all optional: on any failure we fall back to whole toolsets plus the hook.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

logger = logging.getLogger(__name__)

PLATFORM = "meshcore"
PUBLIC_TOOLSET = "meshcore_public"
ADMIN_ONLY_TOOLS = frozenset({"meshcore_admin"})
# Deferred tools are invisible without discovery; these only read metadata, so they are
# always allowed for public senders and are not operator-managed (they are not in the
# toolset registry, so the dashboard picker cannot list them).
DISCOVERY_TOOLS = frozenset({"tool_search", "tool_describe"})
# Built-in tools known to only read. Everything else is "not marked read-only".
KNOWN_READ_ONLY = frozenset({"web_search", "web_extract", "x_search", "vision_analyze",
                             "meshcore_contact", "meshcore_nearby"})
# Read-only, but they fetch whatever URL the model picks. A prompt-injected public turn could
# put the operator's private context into a URL, or reach hosts on the gateway's own network.
# Public senders only get these when the operator picks them by name (MESHCORE_PUBLIC_TOOLS),
# even when their toolset (e.g. "web") is public.
OPT_IN_TOOLS = frozenset({"web_extract"})
# Used when Hermes can't resolve toolsets for us.
FALLBACK_TOOLSET_TOOLS = {"meshcore": {"meshcore_contact", "meshcore_nearby"},
                          "web": {"web_search", "web_extract"}, "search": {"web_search"}}
BLOCK_MESSAGE = ("This tool is not available to public MeshCore senders. Answer from what you can look up "
                 "with the tools you have, or say you can't help with that here.")


# ── Hermes internals (all optional) ─────────────────────────────────────

def _registry():
    try:
        from tools.registry import registry  # Hermes's tool registry, not this plugin's tools.py
        return registry
    except Exception:
        return None


def _mcp_maps() -> Tuple[Dict[str, str], Dict[str, Dict[str, bool]]]:
    """``(tool -> server, server key -> {original tool: readOnly})``, live, across Hermes layouts.

    Hermes has moved MCP provenance twice: it lived on the ``tools.mcp_tool`` shim as
    ``_mcp_tool_server_names`` / ``_tool_read_only_hints``, and now lives on the MCP runtime
    store (``tools.mcp.models.get_runtime_store()``). Read whichever this Hermes has, so a
    public sender's tool list is filtered on both. Both dicts are returned live, not copied:
    a caller that records provenance (the smoke test) must write where the adapter reads.
    """
    try:
        from tools.mcp.models import get_runtime_store  # type: ignore[import-not-found]
        store = get_runtime_store()
    except Exception:
        store = None
    if store is not None:
        servers = getattr(store, "tool_server_names", None)
        hints = getattr(store, "tool_read_only_hints", None)
        if isinstance(servers, dict) or isinstance(hints, dict):
            return (servers if isinstance(servers, dict) else {},
                    hints if isinstance(hints, dict) else {})
    try:
        from tools import mcp_tool as core  # type: ignore[import-not-found]
        servers = getattr(core, "_mcp_tool_server_names", None)
        hints = getattr(core, "_tool_read_only_hints", None)
        return (servers if isinstance(servers, dict) else {},
                hints if isinstance(hints, dict) else {})
    except Exception:
        return {}, {}


def _mcp_naming():
    """``(prefixed tool name, server key resolver)`` from whichever module this Hermes ships."""
    try:
        from tools.mcp.schema import mcp_prefixed_tool_name  # type: ignore[import-not-found]
        from tools.mcp.models import _resolve_server_key  # type: ignore[import-not-found]
        return mcp_prefixed_tool_name, _resolve_server_key
    except Exception:
        pass
    try:
        from tools.mcp_tool_schema import mcp_prefixed_tool_name  # type: ignore[import-not-found]
        from tools.mcp_tool_scope import _resolve_server_key  # type: ignore[import-not-found]
        return mcp_prefixed_tool_name, _resolve_server_key
    except Exception:
        return None, None


def mcp_provenance() -> Dict[str, str]:
    """The live ``tool name -> MCP server`` map, or an empty dict when Hermes exposes none."""
    return _mcp_maps()[0]


def mcp_server_names() -> Set[str]:
    return {str(name) for name in mcp_provenance().values() if name}


def _mcp_read_only(tool_name: str) -> Optional[bool]:
    """The MCP server's own readOnlyHint for a registered tool; None when unknown."""
    servers, hints_by_key = _mcp_maps()
    prefixed_name, resolve_key = _mcp_naming()
    server = servers.get(tool_name)
    if not server or prefixed_name is None or resolve_key is None:
        return None
    try:
        hints = hints_by_key.get(resolve_key(server), {})
        for original, read_only in hints.items():
            if prefixed_name(server, original) == tool_name:
                return bool(read_only)
    except Exception:
        pass
    return None



def resolve_toolset_tools(name: str) -> Set[str]:
    # Our own toolset's tools are always known, even before (or without) Hermes's registry listing them.
    own = set(FALLBACK_TOOLSET_TOOLS["meshcore"]) if name == "meshcore" else set()
    try:
        from toolsets import resolve_toolset
        return set(resolve_toolset(name)) | own
    except Exception:
        return set(FALLBACK_TOOLSET_TOOLS.get(name, ())) | own


def catalog(limit_description: int = 160) -> List[Dict[str, Any]]:
    """Every tool the gateway can offer, for the dashboard's public-access picker."""
    reg = _registry()
    if reg is None:
        return []
    try:
        entries = list(reg.get_all_entries())
    except Exception:
        logger.debug("MeshCore: tool registry unavailable", exc_info=True)
        return []
    servers = mcp_provenance()
    out = []
    for entry in entries:
        name = getattr(entry, "name", "")
        if not name or name in ADMIN_ONLY_TOOLS:
            continue
        read_only = _mcp_read_only(name) if name in servers else (True if name in KNOWN_READ_ONLY else None)
        out.append({
            "name": name,
            "toolset": str(getattr(entry, "toolset", "") or ""),
            "server": servers.get(name),
            "description": " ".join(str(getattr(entry, "description", "") or "").split())[:limit_description],
            "read_only": read_only,
        })
    out.sort(key=lambda t: (t["toolset"], t["name"]))
    return out


def ensure_public_toolset(tools: Iterable[str]) -> bool:
    """Register (or refresh) the runtime toolset holding the operator's chosen tools."""
    chosen = sorted(set(tools) - ADMIN_ONLY_TOOLS)
    if not chosen:
        return False
    try:
        from toolsets import create_custom_toolset
        create_custom_toolset(PUBLIC_TOOLSET, "Tools the operator opened to public MeshCore senders",
                              tools=chosen)
        return True
    except Exception:
        logger.debug("MeshCore: could not register the %s toolset", PUBLIC_TOOLSET, exc_info=True)
        return False


# ── Policy ──────────────────────────────────────────────────────────────

def names_mcp_server(toolsets: Iterable[str], servers: Optional[Set[str]] = None) -> bool:
    servers = mcp_server_names() if servers is None else servers
    return any(t.startswith("mcp-") or t in servers for t in toolsets)


def mcp_servers_for(tools: Iterable[str]) -> List[str]:
    """The ``mcp-<server>`` toolsets behind the chosen MCP tools."""
    owners = mcp_provenance()
    return list(dict.fromkeys(f"mcp-{owners[t]}" for t in tools if owners.get(t)))


def public_toolset_list(public_toolsets: Iterable[str], public_tools: Iterable[str],
                        servers: Optional[Set[str]] = None) -> List[str]:
    """What ``toolsets_for_source`` returns for a non-admin sender."""
    public_tools = list(public_tools)
    names = [t for t in dict.fromkeys(public_toolsets) if t and t not in ADMIN_ONLY_TOOLS]
    if public_tools and ensure_public_toolset(public_tools):
        names.append(PUBLIC_TOOLSET)
    # MCP tools only exist in a session whose list names their server. Name just those servers;
    # the pre_tool_call hook blocks that server's other tools.
    names += mcp_servers_for(public_tools)
    names = list(dict.fromkeys(names)) or ["meshcore"]
    # Without a named MCP server Hermes enables every MCP server for this list. "no_mcp" stops that.
    if not names_mcp_server(names, servers):
        names.append("no_mcp")
    return names


def allowed_public_tools(public_toolsets: Iterable[str], public_tools: Iterable[str]) -> Set[str]:
    public_tools = set(public_tools)
    from_toolsets: Set[str] = set()
    for name in public_toolsets:
        from_toolsets |= resolve_toolset_tools(name)
    allowed = (from_toolsets - OPT_IN_TOOLS) | public_tools | DISCOVERY_TOOLS
    return allowed - ADMIN_ONLY_TOOLS


# ── pre_tool_call hook ──────────────────────────────────────────────────

def _session(name: str) -> str:
    try:
        from gateway.session_context import get_session_env
        return str(get_session_env(name, "") or "")
    except Exception:
        return ""


class _Source:
    def __init__(self, chat_id: str, chat_type: str, user_id: str) -> None:
        self.chat_id, self.chat_type, self.user_id = chat_id, chat_type, user_id


def _live_adapter():
    from . import registry
    adapter = registry.current()
    if adapter is None and len(registry._LIVE) == 1:
        adapter = next(iter(registry._LIVE.values()))
    return adapter


def pre_tool_call(tool_name: str = "", args: Any = None, **_kw) -> Optional[Dict[str, str]]:
    """Veto tools outside the public allowlist in non-admin MeshCore sessions."""
    try:
        if _session("HERMES_SESSION_PLATFORM").lower() != PLATFORM:
            return None
        chat_type = _session("HERMES_SESSION_CHAT_TYPE").lower()
        if "." in chat_type:  # str(ChatType.DM) on enum-based cores
            chat_type = chat_type.rsplit(".", 1)[-1]
        source = _Source(_session("HERMES_SESSION_CHAT_ID"), chat_type, _session("HERMES_SESSION_USER_ID"))
        adapter = _live_adapter()
        if adapter is None:
            return {"action": "block", "message": BLOCK_MESSAGE}
        if adapter.is_admin_source(source):
            return None
        if tool_name in adapter.public_tool_allowlist():
            return None
        logger.info("MeshCore: blocked %s for public sender in %s", tool_name, source.chat_id)
        return {"action": "block", "message": BLOCK_MESSAGE}
    except Exception:
        logger.warning("MeshCore: tool policy check failed; blocking %s", tool_name, exc_info=True)
        return {"action": "block", "message": BLOCK_MESSAGE}
