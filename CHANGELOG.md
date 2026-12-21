# Changelog

## 3.1.0

### Fixed

- **"Bot answers" checkboxes now fill in.** They were derived from the
  gateway's status snapshot, which only puts `monitor_channels` in the payload
  the running gateway was started with. The Channels card now reads
  `GET /config` — the `.env` file itself, the same source the Settings card
  edits — and falls back to the snapshot only when `/config` is unavailable.
  A toggle still shows its result immediately, and the local override is
  dropped once `/config` agrees.

### Changed — the Settings card

- **Channel pickers.** `monitor_channels`, `admin_channels` and
  `require_mention` are chips built from the channels the node actually
  reports ("1 · Hagger Family") instead of hand-typed index lists.
  `require_mention` has an "Every channel (@mention everywhere)" chip.
- **People pickers.** `admin_nodes` and `allowed_users` show the trusted
  contacts as removable chips and a dropdown to add one, rather than a
  comma-separated hex list. Entries that are not in the contact list stay
  visible, marked, and still warn.
- **Inline validation** before a save: TCP port range, 12–64 hex characters,
  channel indexes, `channel:<n>` / `dm:<prefix>` targets. The Save button says
  how many fields need fixing and refuses the request.
- **The env var behind each field** is shown in its hint
  (`GET /config/meta`), so a value in `.env` can be found by name.
- Unsaved fields are marked "· unsaved"; **Reload from disk** discards local
  edits and re-reads `.env`; the dangerous `allow_all_users` toggle and
  **Restart gateway** move behind an **Advanced** disclosure.

## 3.0.4

### Added

- **Contact type filter.** Segmented chips under the search box: All, Repeaters,
  Clients, Rooms, each with its count. The choice is remembered with the page
  size.
- **"Bot answers" as a toggle.** Each channel row in the Channels card now has a
  checkbox that writes `MESHCORE_MONITOR_CHANNELS` through `/config`, so you no
  longer hand-edit a comma list. The row keeps what you just saved, since the
  gateway's snapshot only changes on restart, and the Settings card is
  invalidated so the two views agree.

## 3.0.3

### Added

- **Live status over a WebSocket.** `plugin_api.py` gains `@router.websocket
  ("/events")`, which pushes a small `/status`-shaped digest once a second when
  the snapshot changed. `desktop/plugin.js` subscribes through `ctx.socket`
  and merges each frame into the cached `/status` query, so a link drop, a
  returning packet or a new battery reading appears within a second instead of
  at the next poll. One socket serves the page, the chip and the settings page.
- Polling stays as the fallback: 5 s when no socket is available (an older
  host, or an OAuth remote that refuses the dial), 30 s as a safety net when
  one is.

### Tests

- A WebSocket test opens `/events` with the FastAPI test client and asserts the
  first frame's shape.
- The desktop contract test now requires `ctx.socket` to be bound and cleared
  on dispose.

## 3.0.2

### Added

- **Preferences that survive a reload.** `ctx.storage` keeps the contact page
  size (15 / 25 / 50, picked in the card header) and the last repeater and
  query chosen in the remote-query form.
- **Settings ▸ Plugins entry.** A MeshCore page under Settings shows the
  connection, node and contact counts, with buttons to open the page and send a
  flood advert. Feature-detected, so a host without
  `registerSettingsPage` still loads the plugin.
- **Keybinds.** ⌘⌥M opens MeshCore and ⌘⌥A sends a flood advert, both
  rebindable in Settings ▸ Keybinds and listed in the ⌘K palette.
- A shared `sendAdvert()` action, so the page, the keybind and the settings
  row report success and failure the same way.

## 3.0.1

### Changed

- The Contacts card pages the list, 15 rows a page, with a `1–15 of 312` count
  and Prev / Next. A node with hundreds of contacts no longer pushes the rest
  of the page down. Filtering resets to page 1, and the page clamps when the
  list shrinks.
- Contacts moves to the end of the page grid, so status, repeater query,
  channels, settings and public access come first.

## 3.0.0

The UI moved from the deprecated web dashboard to the Hermes Desktop Plugin
SDK. The radio, the tools and the backend routes are unchanged.

### Changed

- **The MeshCore panel is a Hermes Desktop plugin.** `desktop/plugin.js` is a
  single ESM file on `@hermes/plugin-sdk`. It registers a `/meshcore` page, a
  sidebar row, a ⌘K command and a status-bar chip (connection dot, node name,
  click-through). No build step, no bundled JavaScript.
- **`dashboard/api.py` is now `dashboard/plugin_api.py`**, the name the SDK
  documents for a plugin's backend. Same routes, same
  `/api/plugins/meshcore-platform/` mount; `dashboard/manifest.json` declares
  it and the version.
- **The legacy web dashboard tab is a pointer only.** `dashboard/legacy-tab.js`
  replaces the 30 KB React bundle (now deleted) and says where the panel went.
  That dashboard is deprecated and slated for removal, so it gets no controls.
- The desktop half ships off by default: it inventories in Capabilities ▸
  Plugins and registers nothing until the user turns it on, matching the
  Python half's `plugins.enabled` gate.
- Reading a contact's key now copies `dm:<prefix>` to the clipboard, for
  pasting into a home channel or watch target.

### Fixed

- **Public-access MCP filtering works on current Hermes.** The plugin read MCP
  provenance (which server registered a tool) from `tools.mcp_tool`'s private
  dicts. Hermes moved that state to the MCP runtime store
  (`tools.mcp.models.get_runtime_store()`) and moved the naming helpers into
  `tools.mcp.schema` / `tools.mcp.models`, so on current releases the map read
  empty: a picked MCP tool brought no server (public senders got `no_mcp`
  instead of `mcp-<server>`) and every MCP tool showed as "not marked" rather
  than read-only. `access.py` now resolves both layouts, newest first, and the
  smoke test records provenance through the one map it reads.

### Added

- A status-bar chip showing live connection state, so a dropped link is
  visible without opening the page.
- `tests/test_desktop_plugin.py` pins the contract between the halves: the
  plugin id matches the folder and both manifests, the desktop half imports
  only `@hermes/plugin-sdk`, `react` and `react/jsx-runtime`, every
  `ctx.rest` path has a route in `plugin_api.py`, and the manifest's `api`
  and `entry` files exist.

### Removed

- `dashboard/dist/index.js` — the legacy dashboard bundle, superseded by
  `desktop/plugin.js`.

## 2.3.0

### Security

- Admin keys need at least 12 hex characters (`MESHCORE_ADMIN_NODES` and
  `MESHCORE_ALLOWED_USERS`). Shorter entries are ignored with a warning, and
  the dashboard refuses them. An 8-character admin prefix is only 32 bits: a
  generated key could match it in minutes and get operator access over DM.
  Allowlist prefixes of 8-11 characters are no longer matched against contacts.
- Admin DMs are checked against the sender's full key. The radio only reports
  the first 6 key bytes, so the plugin now looks up the sender's contact and
  requires its key to start with your entry (a full 64-character entry pins the
  exact key). When two contacts share the same 6 bytes, nobody gets admin.
- `web_extract` is opt-in for public senders even when the `web` toolset is
  public. It fetches any URL, which gives a prompt-injected turn a way to send
  out private context or reach hosts on the gateway's network. Pick it on the
  Public access card to allow it.
- Rate-limit notices only go to senders the gateway will answer (admins,
  allowlisted keys, or everyone with `MESHCORE_ALLOW_ALL_USERS`). Strangers
  outside the allowlist no longer get a DM back.
- Dashboard POST endpoints require `Content-Type: application/json`, so another
  web page cannot drive them with a plain form post.

### Fixed

- A DM or channel message that reaches the gateway after its sync request
  timed out is now delivered. Before, the next command discarded it, and the
  node had already dequeued it, so it was lost. The companion protocol has no
  request ids, so a late `OK`/`ERROR` can still be credited to the next
  command.
- Repeater watch keeps its silence clock and open problems across gateway
  restarts (`.meshcore/watch.json`). A restart used to reset the clock, so a
  dead repeater was reported late, or never if the gateway restarted often.
- Rate-limit notices are sent off the inbound path, so waiting for their ACK
  no longer holds up the next message.
- A channel message refused by the channel-wide rate limit no longer uses up
  its sender's own quota.
- Admin query waits now cover the worst case. That is 270 s for one command and
  450 s for `all`, which includes waiting behind a repeater-watch check. The
  dashboard waits the same.
- `MESHCORE_MAX_CHUNKS` is capped at 20. Part markers leave room for
  3-digit counts if `split_for_mesh` is used with more parts.
- The dashboard's `.env` writer drops later duplicates of a key it updates,
  which would otherwise override the new value.
- The dashboard manifest version matches the plugin again.

### Changed

- `Settings` moved to `settings.py` and the per-turn prompts to `prompts.py`.
  `adapter.py` re-exports both.

## 2.2.0

### Added

- Monitored channels that do not require a mention now mark their inbound
  messages `reply_expected=False`, and the per-turn prompt says a message that
  is not addressed to the bot can be left unanswered with a `NO_REPLY` marker.
  A chatty channel previously forced a reply to every message it carried
  (silence is only honoured by the gateway when `reply_expected` is false), so
  the bot would answer other people's conversations. Mention-gated channels and
  admin channels still expect a reply, and DMs are unchanged. Passed through
  when the running Hermes supports the `MessageEvent.reply_expected` field,
  skipped otherwise.

## 2.1.2

### Fixed

- Public senders can discover the tools the operator opened to them. MCP tools
  are deferred in Hermes, so an agent only sees them after calling `tool_search`
  or `tool_describe`; both are core built-ins rather than toolset members, so the
  Public access picker never listed them and the `pre_tool_call` hook blocked
  them. They are now always allowed for public senders (metadata-only calls;
  execution is still vetoed) and stay out of `MESHCORE_PUBLIC_TOOLS` so a card
  save cannot drop them.

## 2.1.1

### Fixed

- MCP tools picked on the Public access card now reach public senders.
  2.1.0 put them in the public toolset but still sent Hermes `no_mcp`, so
  their servers never loaded. The public list now names the servers behind
  the picked tools, and the hook still blocks those servers' other tools.

## 2.1.0

### Security

- Public senders no longer get every MCP server and plugin toolset. Hermes
  adds all enabled MCP servers and plugin toolsets to a platform's tool
  list unless told otherwise, so a stranger on the mesh could reach, for
  example, a Home Assistant MCP server. The public list now carries
  Hermes's `no_mcp` marker, and a `pre_tool_call` hook blocks any tool
  outside the public allowlist in non-admin MeshCore sessions. The hook
  fails closed. Admins are unaffected.

### Added

- **Public access** card on the dashboard: every tool the running gateway
  has, grouped by toolset and marked read-only, can change things, or not
  marked. Tick the ones strangers may use.
- `MESHCORE_PUBLIC_TOOLS`: single extra tools for non-admin senders, which
  the card writes.
- `GET /api/plugins/meshcore-platform/tools` for the card.

## 2.0.3

### Changed

- Strangers get help with general information again. 2.0.0's prompt was so
  strict that the model deflected ordinary questions. It now tells the
  model to help anyone with weather, the mesh, propagation, news and general
  knowledge, and to keep only two things off limits: the operator's
  personal information, and changing anything on the operator's behalf.
- Public senders get the `web` toolset (read-only search and extract) as
  well as `meshcore` by default.
- Admin channels get everything: the prompt no longer tells the model to
  keep memory and the user profile from their members. It still doesn't
  assume the sender is the operator, since channel names are unverified.

### Added

- "Tools for everyone else" (`MESHCORE_PUBLIC_TOOLSETS`) on the dashboard.

## 2.0.2

### Fixed

- Messages are no longer refused by Hermes with "Hermes refused this
  message (invalid_params)". Current Hermes rejects inbound events that
  carry platform metadata it doesn't know, and the adapter attached radio
  details there. They were already in the per-message prompt, so the
  metadata is gone.
- The dashboard's contact list and contact picker reload when the gateway
  reconnects, instead of staying on "Gateway not connected" after a
  restart.
- A stray "0" no longer appears under the home channel field.

### Added

- The admin node and allowed sender fields warn about keys that aren't in
  the node's contacts.

## 2.0.1

### Fixed

- The dashboard tab finds the profile that runs MeshCore. When the
  dashboard's own profile has no MeshCore gateway (for example, the bot
  runs under `hermes -p meshcore` and the dashboard on the default
  profile), it uses the profile whose gateway reported most recently. 2.0.0
  only looked at the dashboard's own profile, so it showed "Disconnected"
  while the bot was running fine. Settings, channel changes and queries
  follow the same profile. The status card shows which one it is.

### Added

- Node connection settings on the dashboard: host and port, plus a
  "Test connection" button. The test only runs while the gateway isn't
  connected, because the node serves one client at a time.
- Home channel and repeater-watch alert target on the dashboard, with a
  contact picker and a warning when the key isn't one of the node's
  contacts.
- When the gateway can't connect, the dashboard shows why: for example,
  refused, timed out, or connected but the node never answered (usually
  the MeshCore app or an old gateway process holding the link).

## 2.0.0

A ground-up rebuild against the current Hermes platform plugin contract.

### Fixed

- Reconnects no longer cancel themselves. On link loss the adapter reports a
  retryable fatal error and lets the gateway's reconnect watcher rebuild it.
  The old silence watchdog only ever fired once.
- Remote queries return as soon as the repeater answers, instead of always
  waiting out the full timeout. Replies are matched by tag.
- DMs and channel messages that arrive during a remote query are no longer
  swallowed.
- DM text containing a colon is no longer cut at the colon.
- Repeater CLI replies (`txt_type` 1) no longer reach the agent as chat.
- The `all` command works, and logs in once.
- Commands that silently returned the status block (`ver`, `board`,
  `get …`) have been removed.
- Tools and the dashboard no longer pick up another profile's adapter or
  state.
- The `meshcore_contact` and `meshcore_admin` tools now exist in CLI and TUI
  sessions (`provides_tools`).
- The dashboard backend imports when Hermes loads it standalone. Config
  writes are validated (no `.env` injection), and the restart button no
  longer blocks the dashboard.
- Replies are split once, by bytes, with room for the node name on channels.
- Disconnecting no longer hangs on Python 3.11, where `asyncio.wait_for`
  could swallow a cancellation and stall the gateway's reconnect.

### Added

- Gateway-side allowlist integration: `MESHCORE_GROUP_ALLOWED_CHATS`,
  resolution of short pubkey prefixes, and pairing codes never broadcast
  when an allowlist is set.
- Cron and `hermes send` delivery through the running gateway (standalone
  sender).
- A scoped lock, so two profiles cannot fight over one node.
- `MESHCORE_PUBLIC_TOOLSETS`, `MESHCORE_ADMIN_TOOLSETS`,
  `MESHCORE_MAX_MESSAGE_BYTES`, `MESHCORE_MAX_CHUNKS` and
  `MESHCORE_ADVERT_ON_START`.
- Every message tells the model who sent it, and whether that sender is the
  operator (verified by radio key). This stops the model treating everyone
  on a public channel as the operator, using the operator's name, or
  repeating their memory and profile. The README covers the stronger fix: a
  separate profile with memory turned off.
- Multi-part replies no longer lose parts:
  - Parts are paced by LoRa airtime instead of a fixed 1 second, so the next
    part isn't sent while repeaters are still relaying the last one.
  - Replies are sent one at a time, never interleaved.
  - DM parts wait for the recipient's ACK and are retried once over a flood
    route if none arrives.
- Only final answers go over the air. The platform declares Hermes's
  "minimal" display tier, so there are no tool-progress, streaming, interim,
  reasoning, long-running or busy-ack messages.
- A per-sender rate limit (`MESHCORE_RATE_LIMIT`, default 6 per 10 minutes).
  Admins are exempt.
- Recent channel messages go along with a mention as context
  (`MESHCORE_CHANNEL_CONTEXT`).
- `meshcore_nearby` tool: the nearest repeaters or nodes, by advert position.
- Repeater watch (`MESHCORE_WATCH_*`): DMs you when a watched repeater stops
  advertising or reports a low battery, and when it recovers.
- Add and remove channels on the node from the dashboard. Hashtag channels
  derive their key from the name; private channels take a key or get a
  random one.
- Experimental USB serial support (`MESHCORE_HOST=serial:/dev/ttyUSB0`).
- `@[Name]` mentions, as sent by the MeshCore app.
- New remote commands: `telemetry`, `acl` and `regions`, with parsed output.
- A new test suite with a fake companion node over TCP, and CI that runs it.

### Breaking changes and migration

- `channel:N` entries in `MESHCORE_ALLOWED_USERS` are no longer honoured by
  the gateway's allowlist. Move them to `MESHCORE_GROUP_ALLOWED_CHATS`. A
  warning is logged until you do.
- Admins now get the profile's own `platform_toolsets.meshcore` instead of a
  hard-coded list. Set `MESHCORE_ADMIN_TOOLSETS` to pin one.
- Public senders can no longer run gateway slash commands.
- `meshcore_admin_query` is merged into `meshcore_admin`. The command names
  are now `status`, `telemetry`, `neighbours`, `acl`, `owner`, `clock`,
  `regions` and `all`. Old spellings that map to the same data
  (`neighbors`, `stats-core`, `req_status`, …) still work.
- `MESHCORE_ADMIN_NODES` entries shorter than 8 hex characters are ignored.
- The dashboard no longer accepts repeater passwords, because they would
  have to be written to disk. Use guest access, or ask the agent from an
  admin DM.
- The dashboard step is now `hermes plugins enable meshcore-platform`. The
  old `dashboard.trusted_plugin_apis` setting never existed in Hermes and can
  be removed.

## 1.11.0

- Support Hermes singular multiplexed gateways with a per-profile adapter registry.
- Remove the process-wide MeshCore adapter singleton that prevented multiple profiles.
- Resolve the active adapter by profile context for tool handlers.
- Derive profile-scoped IPC state from `HERMES_HOME` when `HERMES_PROFILE_DIR` is not explicitly set.
- Align the dashboard manifest version with the plugin release.

## 1.10.1

- Fix package-relative `meshcore_utils` imports when Hermes loads the plugin as a package.
- Retain a narrow top-level import fallback for the standalone test runner.
- Restore passwordless cross-process admin-query submission while keeping gateway-side authorization.
- Tighten parser boundary validation and add regression coverage for malformed frames.
- Fix dashboard radio-stat key mapping and CI Python executable resolution.

## 1.10.0

- Enforce source-scoped admin tool access with a dedicated `meshcore_admin` toolset.
- Reject arbitrary remote commands; only documented read-only commands are accepted.
- Replace global IPC files with profile-scoped, atomic `0600` files and request IDs.
- Reject password-bearing cross-process IPC; passwords remain in-memory only.
- Align dashboard configuration with the adapter's scoped environment keys.
- Harden packet parsing, frame bounds, field lengths, and count validation.
- Add focused security/regression tests and CI coverage.

## 1.9.7

- Previous release.
