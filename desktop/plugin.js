/**
 * MeshCore — Hermes Desktop half.
 *
 * A `/meshcore` page (sidebar nav row + palette entry + status-bar chip) over
 * the plugin's existing Python backend, `dashboard/plugin_api.py`, reached
 * through `ctx.rest` — `/status` becomes `/api/plugins/meshcore-platform/status`,
 * namespace-scoped by construction. No build step: this file is loaded
 * uncompiled, so the UI is written as `jsx()` / `jsxs()` calls and the only
 * importable specifiers are `@hermes/plugin-sdk`, `react` and
 * `react/jsx-runtime`.
 *
 * Ships off by default: the desktop half inventories in Capabilities ▸ Plugins
 * (Hermes Market ▸ Plugins in the redesign) and registers nothing until the
 * user turns it on, matching the Python half's `plugins.enabled` gate.
 *
 * The legacy web dashboard (`hermes dashboard`) keeps a small pointer tab
 * (`dashboard/legacy-tab.js`) because that surface cannot render this SDK.
 */

import {
  Badge,
  Button,
  Checkbox,
  Codicon,
  Input,
  KEYBINDS_AREA,
  ListRow,
  PALETTE_AREA,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  STATUSBAR_AREAS,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tip,
  cn,
  host,
  useQuery,
  useQueryClient
} from '@hermes/plugin-sdk'
import * as React from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const PLUGIN_ID = 'meshcore-platform'
const PAGE_PATH = '/meshcore'
const STATUS_INTERVAL_MS = 5000

// ctx.rest / ctx.os, bound in register(). Components are rendered by the host,
// not by this module, so they cannot receive `ctx` as an argument.
let rest = null
let clipboard = null
let storage = null
let socket = null

/** A remembered preference (`ctx.storage`, namespaced per plugin). */
function pref(key, fallback) {
  return storage ? storage.get(key, fallback) : fallback
}

function setPref(key, value) {
  if (storage) storage.set(key, value)
}

function api(path, options) {
  if (!rest) {
    return Promise.reject(new Error('MeshCore backend is not wired up yet'))
  }
  return rest(path, options)
}

function post(path, body) {
  return api(path, { method: 'POST', body: body || {} })
}

// ── formatting ──────────────────────────────────────────────────────────────

function dash(value) {
  return value === null || value === undefined || value === '' ? '—' : String(value)
}

function errText(error) {
  if (!error) return ''
  return String(error.detail || error.message || error)
}

function ago(ts) {
  if (!ts) return '—'
  const seconds = Date.now() / 1000 - ts
  if (seconds < 0) return 'just now'
  if (seconds < 60) return `${Math.round(seconds)}s ago`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`
  return `${Math.round(seconds / 86400)}d ago`
}

function uptime(seconds) {
  if (seconds === null || seconds === undefined) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return `${days ? `${days}d ` : ''}${hours}h ${minutes}m`
}

function splitList(value) {
  return String(value || '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
}

// ── shared bits ─────────────────────────────────────────────────────────────

const CARD = 'rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-card) p-3'
const HEADING =
  'mb-2 flex items-center gap-1.5 text-[0.7rem] font-semibold tracking-[0.06em] text-(--ui-text-tertiary) uppercase'
const ROW_LABEL = 'shrink-0 text-(--ui-text-tertiary)'
const ROW_VALUE = 'min-w-0 truncate text-right text-(--ui-text-primary) tabular-nums'
const HINT = 'mt-1 text-[0.7rem] leading-4 text-(--ui-text-tertiary)'
const NOTE = 'mt-2 text-[0.72rem] leading-4 text-(--ui-text-secondary)'
const WARN = 'mt-2 text-[0.72rem] leading-4 text-(--ui-red)'

function Section({ title, icon, aside, children }) {
  return jsxs('section', {
    className: CARD,
    children: [
      jsxs('div', {
        className: 'mb-2 flex items-center gap-2',
        children: [
          jsx('h2', { className: cn(HEADING, 'mb-0'), children: [icon ? `${icon} ` : '', title] }),
          aside ? jsx('div', { className: 'ml-auto flex items-center gap-1.5', children: aside }) : null
        ]
      }),
      children
    ]
  })
}

function Row({ label, value, mono, strong }) {
  return jsxs('div', {
    className:
      'flex items-baseline justify-between gap-3 border-b border-(--ui-stroke-quaternary) py-1 text-xs last:border-0',
    children: [
      jsx('span', { className: ROW_LABEL, children: label }),
      jsx('span', {
        className: cn(ROW_VALUE, mono && 'font-mono text-[0.72rem]', strong && 'font-medium'),
        children: dash(value)
      })
    ]
  })
}

function Msg({ children, tone }) {
  if (!children) return null
  return jsx('div', { className: tone === 'error' ? WARN : NOTE, children })
}

function Field({ label, hint, children }) {
  return jsxs('label', {
    className: 'block',
    children: [
      jsx('span', {
        className: 'mb-1 block text-[0.72rem] font-medium text-(--ui-text-secondary)',
        children: label
      }),
      children,
      hint ? jsx('span', { className: cn(HINT, 'block'), children: hint }) : null
    ]
  })
}

// ── queries ─────────────────────────────────────────────────────────────────

const STATUS_KEY = ['meshcore', 'status']

/** Overlay a pushed digest onto the cached /status payload, two levels deep. */
function mergeStatus(previous, digest) {
  return {
    ...previous,
    ...digest,
    node: { ...(previous.node || {}), ...(digest.node || {}) },
    stats: { ...(previous.stats || {}), ...(digest.stats || {}) }
  }
}

// One socket for the whole plugin, however many components want live data.
let liveRefs = 0
let liveOff = null

/**
 * `/status` plus the live `/events` socket.
 *
 * The socket pushes a small digest within a second of a change, so a link drop
 * or a returning packet shows up without waiting for a poll. Polling stays as
 * the fallback: every 5 s when no socket is available (an older host, or an
 * OAuth remote that refuses the dial), and every 30 s as a safety net when one
 * is.
 */
function useLiveStatus() {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => api('/status'),
    refetchInterval: socket ? 30_000 : STATUS_INTERVAL_MS,
    staleTime: 2000
  })

  React.useEffect(() => {
    if (!socket) return undefined
    liveRefs += 1
    if (liveRefs === 1) {
      liveOff = socket('/events', frame => {
        if (!frame || frame.type !== 'status' || !frame.status) return
        client.setQueryData(STATUS_KEY, previous =>
          previous ? mergeStatus(previous, frame.status) : previous
        )
      })
    }
    return () => {
      liveRefs -= 1
      if (liveRefs === 0 && liveOff) {
        liveOff()
        liveOff = null
      }
    }
  }, [client])

  return status
}

// ── node status ─────────────────────────────────────────────────────────────

function StatusSection({ data }) {
  const node = data.node || {}
  const stats = data.stats || {}
  const counts = data.contacts || {}
  const radio = node.radio || {}
  const channels = data.channels || {}
  const connected = !!data.connected
  const [message, setMessage] = React.useState(null)
  const [busy, setBusy] = React.useState(false)

  const state = connected
    ? { label: 'Connected', variant: 'success' }
    : data.fresh === false && data.updated_at
      ? { label: `Stale (${Math.round(data.age_s || 0)}s)`, variant: 'warn' }
      : { label: 'Disconnected', variant: 'destructive' }

  const sendAdvert = () => {
    setBusy(true)
    setMessage('Sending advert…')
    post('/advert')
      .then(() => {
        setMessage('Advert queued')
        host.notify({ kind: 'info', message: 'MeshCore advert queued' })
      })
      .catch(error => setMessage(errText(error)))
      .then(() => setBusy(false))
  }

  const radioText = radio.freq_mhz
    ? `${radio.freq_mhz} MHz · BW ${radio.bw_khz} · SF${radio.sf} · CR${radio.cr}`
    : null

  return jsxs(Section, {
    title: 'Node',
    icon: '📡',
    aside: jsx(Badge, { variant: state.variant, children: state.label }),
    children: [
      jsxs('div', {
        children: [
          jsx(Row, { label: 'Gateway', value: data.host ? `${data.host}:${data.port}` : null, mono: true }),
          jsx(Row, { label: 'Hermes profile', value: data.profile }),
          jsx(Row, { label: 'Name', value: node.name, strong: true }),
          jsx(Row, { label: 'Pubkey', value: node.pubkey_prefix, mono: true }),
          jsx(Row, {
            label: 'Firmware',
            value: [node.model, node.firmware].filter(Boolean).join(' ') || null
          }),
          jsx(Row, { label: 'Radio', value: radioText }),
          jsx(Row, {
            label: 'Battery',
            value: stats.battery_mv ? `${(stats.battery_mv / 1000).toFixed(2)} V` : null
          }),
          jsx(Row, { label: 'Uptime', value: uptime(stats.uptime_s) }),
          jsx(Row, {
            label: 'Noise / RSSI / SNR',
            value: [stats.noise, stats.rssi, stats.snr].map(dash).join(' / '),
            mono: true
          }),
          jsx(Row, {
            label: 'Packets rx / tx',
            value: `${dash(stats.rx_packets)} / ${dash(stats.tx_packets)}`
          }),
          jsx(Row, {
            label: 'Contacts',
            value: `${dash(counts.total)} (${dash(counts.repeaters)} repeaters, ${dash(counts.clients)} clients, ${dash(counts.rooms)} rooms)`
          }),
          jsx(Row, {
            label: 'Channels',
            value:
              Object.keys(channels)
                .map(index => `${index}: ${channels[index]}`)
                .join(', ') || null
          }),
          jsx(Row, { label: 'Last message', value: ago(data.last_message_at) })
        ]
      }),
      data.error ? jsx(Msg, { tone: 'error', children: data.error }) : null,
      !connected && data.last_error
        ? jsx(Msg, {
            tone: 'error',
            children: `Last error (${ago(data.last_error.at)}): ${data.last_error.message}`
          })
        : null,
      jsxs('div', {
        className: 'mt-3 flex flex-wrap items-center gap-2',
        children: [
          jsx(Button, {
            disabled: !connected || busy,
            onClick: sendAdvert,
            size: 'sm',
            variant: 'secondary',
            children: 'Send flood advert'
          }),
          message ? jsx('span', { className: HINT, children: message }) : null
        ]
      })
    ]
  })
}

// ── contacts ────────────────────────────────────────────────────────────────

const PAGE_SIZES = [15, 25, 50]

function ContactsSection({ connected }) {
  const [pageSize, setPageSize] = React.useState(() => {
    const saved = Number(pref('contactsPageSize', 15))
    return PAGE_SIZES.includes(saved) ? saved : 15
  })
  const [filter, setFilter] = React.useState('')
  const [page, setPage] = React.useState(0)
  const [typeFilter, setTypeFilter] = React.useState(() => String(pref('contactsType', 'all') || 'all'))
  const [note, setNote] = React.useState(null)
  const contactsQuery = useQuery({
    queryKey: ['meshcore', 'contacts'],
    queryFn: () => api('/contacts'),
    enabled: connected,
    refetchInterval: connected ? 60_000 : false
  })

  const contacts = (contactsQuery.data && contactsQuery.data.contacts) || []
  const needle = filter.trim().toLowerCase()
  const matching = contacts.filter(
    contact =>
      (typeFilter === 'all' || contact.type === typeFilter) &&
      (!needle ||
        String(contact.name || '')
          .toLowerCase()
          .includes(needle) ||
        String(contact.pubkey || '').startsWith(needle))
  )

  const countOf = type =>
    type === 'all' ? contacts.length : contacts.filter(contact => contact.type === type).length

  // Keep the card a fixed page high: a 300-contact node otherwise pushes the
  // whole grid down. The page clamps, so a shorter list after a refresh or a
  // new filter never lands on an empty page.
  const pages = Math.max(1, Math.ceil(matching.length / pageSize))
  const current = Math.min(page, pages - 1)
  const first = current * pageSize
  const visible = matching.slice(first, first + pageSize)

  const copyKey = contact => {
    const text = `dm:${contact.pubkey_prefix}`
    Promise.resolve(clipboard ? clipboard(text) : navigator.clipboard.writeText(text))
      .then(() => setNote(`Copied ${text} (${contact.name || 'contact'})`))
      .catch(() => setNote(`Copy failed — use ${text}`))
  }

  const footer =
    matching.length > pageSize
      ? jsxs('div', {
          className:
            'mt-3 flex items-center gap-1.5 gap-x-2 border-t border-(--ui-stroke-quaternary) pt-2 text-[0.7rem] text-(--ui-text-tertiary)',
          children: [
            jsx('span', {
              className: 'tabular-nums',
              children: `${first + 1}–${Math.min(first + pageSize, matching.length)} of ${matching.length}`
            }),
            jsx('span', { className: 'ml-auto', children: `page ${current + 1} / ${pages}` }),
            jsx(Button, {
              disabled: current === 0,
              onClick: () => setPage(current - 1),
              size: 'micro',
              variant: 'text',
              children: 'Prev'
            }),
            jsx(Button, {
              disabled: current >= pages - 1,
              onClick: () => setPage(current + 1),
              size: 'micro',
              variant: 'text',
              children: 'Next'
            })
          ]
        })
      : matching.length
        ? jsx('div', {
            className: 'mt-5 text-[0.7rem] text-(--ui-text-tertiary)',
            children: `${matching.length} contact${matching.length === 1 ? '' : 's'}`
          })
        : null

  return jsxs(Section, {
    title: 'Contacts',
    icon: '👥',
    aside: jsxs('div', {
      className: 'flex items-center gap-1.5',
      children: [
        jsx(Badge, { variant: 'muted', size: 'xs', children: dash(contacts.length) }),
        jsxs(Select, {
          value: String(pageSize),
          onValueChange: next => {
            const size = Number(next)
            setPageSize(size)
            setPage(0)
            setPref('contactsPageSize', size)
          },
          children: [
            jsx(SelectTrigger, {
              className: 'h-6 px-1.5 text-[0.65rem]',
              children: jsx(SelectValue, {})
            }),
            jsx(SelectContent, {
              children: PAGE_SIZES.map(size =>
                jsx(SelectItem, { value: String(size), children: `${size} / page` }, size)
              )
            })
          ]
        })
      ]
    }),
    children: [
      jsx(Input, {
        placeholder: 'Filter by name or pubkey…',
        value: filter,
        onChange: event => {
          setFilter(event.target.value)
          setPage(0)
        }
      }),
      jsx('div', {
        className: 'mt-2',
        children: jsx(SegmentedControl, {
          onChange: value => {
            setTypeFilter(value)
            setPage(0)
            setPref('contactsType', value)
          },
          options: [
            { id: 'all', label: `All ${countOf('all')}` },
            { id: 'repeater', label: `Repeaters ${countOf('repeater')}` },
            { id: 'client', label: `Clients ${countOf('client')}` },
            { id: 'room', label: `Rooms ${countOf('room')}` }
          ],
          value: typeFilter
        })
      }),
      contactsQuery.error ? jsx(Msg, { tone: 'error', children: errText(contactsQuery.error) }) : null,
      !connected
        ? jsx(Msg, { children: 'The gateway is not connected, so the node’s contact list is unavailable.' })
        : null,
      jsxs('table', {
        className: 'mt-2 w-full border-collapse text-[0.72rem]',
        children: [
          jsx('thead', {
            children: jsx('tr', {
              className: 'text-(--ui-text-tertiary)',
              children: ['Name', 'Type', 'Hops', 'Pubkey', 'Heard'].map(label =>
                jsx(
                  'th',
                  { className: 'px-1 py-1 text-left font-medium', children: label },
                  label
                )
              )
            })
          }),
          jsx('tbody', {
            children: visible.length
              ? visible.map(contact =>
                  jsxs(
                    'tr',
                    {
                      className: 'border-b border-(--ui-stroke-quaternary) last:border-0',
                      children: [
                        jsx('td', { className: 'px-1 py-0.5', children: contact.name || '—' }),
                        jsx('td', {
                          className: 'px-1 py-0.5 text-(--ui-text-secondary)',
                          children: contact.type
                        }),
                        jsx('td', {
                          className: 'px-1 py-0.5 text-(--ui-text-secondary)',
                          children: contact.hops < 0 ? 'flood' : dash(contact.hops)
                        }),
                        jsx('td', {
                          className: 'px-1 py-0.5 font-mono text-[0.7rem]',
                          children: jsx(Tip, {
                            label: `Copy dm:${contact.pubkey_prefix}`,
                            children: jsx('button', {
                              className:
                                'cursor-pointer rounded-[3px] text-(--ui-text-secondary) hover:text-(--ui-text-primary) hover:underline',
                              onClick: () => copyKey(contact),
                              type: 'button',
                              children: contact.pubkey_prefix
                            })
                          })
                        }),
                        jsx('td', {
                          className: 'px-1 py-0.5 text-(--ui-text-tertiary)',
                          children: ago(contact.last_advert)
                        })
                      ]
                    },
                    contact.pubkey
                  )
                )
              : jsx('tr', {
                  children: jsx('td', {
                    className: 'px-1 py-2 text-(--ui-text-tertiary)',
                    colSpan: 5,
                    children: contactsQuery.isLoading ? 'Loading…' : 'No contacts match.'
                  })
                })
          })
        ]
      }),
      footer,
      jsx(Msg, { children: note })
    ]
  })
}

// ── remote repeater query ───────────────────────────────────────────────────

const FALLBACK_COMMANDS = ['status', 'telemetry', 'neighbours', 'acl', 'owner', 'clock', 'regions']

function AdminSection({ adminEnabled }) {
  const [node, setNode] = React.useState(() => String(pref('adminNode', '') || ''))
  const [command, setCommand] = React.useState(() => String(pref('adminCommand', 'status') || 'status'))
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState(null)
  const timer = React.useRef(null)

  const nodesQuery = useQuery({
    queryKey: ['meshcore', 'nodes'],
    queryFn: () => api('/nodes'),
    staleTime: 30_000
  })
  const nodes = (nodesQuery.data && nodesQuery.data.nodes) || []
  const commands = (nodesQuery.data && nodesQuery.data.commands) || {}
  const commandNames = Object.keys(commands).length ? Object.keys(commands) : FALLBACK_COMMANDS

  React.useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current)
    },
    []
  )

  const pollResult = (requestId, limitMs) => {
    const started = Date.now()
    timer.current = setInterval(() => {
      api(`/admin/result?request_id=${encodeURIComponent(requestId)}`)
        .then(response => {
          if (response.status === 'complete') {
            clearInterval(timer.current)
            setBusy(false)
            setResult(response.result)
          } else if (Date.now() - started > limitMs) {
            clearInterval(timer.current)
            setBusy(false)
            setResult({
              error: response.queued
                ? 'The gateway never picked the request up'
                : 'No answer from the repeater in time'
            })
          }
        })
        .catch(error => {
          clearInterval(timer.current)
          setBusy(false)
          setResult({ error: errText(error) })
        })
    }, 2000)
  }

  const run = () => {
    if (!node) {
      setResult({ error: 'Pick a repeater or room first' })
      return
    }
    setBusy(true)
    setResult(null)
    post('/admin/query', { node, command })
      .then(response => pollResult(response.request_id, command === 'all' ? 460_000 : 280_000))
      .catch(error => {
        setBusy(false)
        setResult({ error: errText(error) })
      })
  }

  const failed = result && result.error && !result.results

  return jsxs(Section, {
    title: 'Remote repeater query',
    icon: '🛰️',
    aside: adminEnabled
      ? null
      : jsx(Badge, { variant: 'warn', size: 'xs', children: 'admin off' }),
    children: [
      !adminEnabled
        ? jsx(Msg, {
            children: 'Remote admin is disabled. Set MESHCORE_ADMIN_NODES to enable it.'
          })
        : null,
      jsxs('div', {
        className: 'mb-2 grid gap-2 sm:grid-cols-2',
        children: [
          jsx(Field, {
            label: 'Node',
            children: jsxs(Select, {
              value: node,
              onValueChange: value => {
              setNode(value)
              setPref('adminNode', value)
            },
              children: [
                jsx(SelectTrigger, {
                  className: 'w-full',
                  children: jsx(SelectValue, { placeholder: 'Select a repeater or room…' })
                }),
                jsx(SelectContent, {
                  children: nodes.map(entry =>
                    jsx(
                      SelectItem,
                      {
                        value: entry.pubkey_prefix,
                        children: `${entry.name || entry.pubkey_prefix} ${entry.hops >= 0 ? `(${entry.hops} hops)` : '(flood)'}`
                      },
                      entry.pubkey
                    )
                  )
                })
              ]
            })
          }),
          jsx(Field, {
            label: 'Query',
            children: jsxs(Select, {
              value: command,
              onValueChange: value => {
                setCommand(value)
                setPref('adminCommand', value)
              },
              children: [
                jsx(SelectTrigger, {
                  className: 'w-full',
                  children: jsx(SelectValue, { placeholder: 'status' })
                }),
                jsx(SelectContent, {
                  children: [
                    ...commandNames.map(name =>
                      jsx(
                        SelectItem,
                        {
                          value: name,
                          children: commands[name] ? `${name} — ${commands[name]}` : name
                        },
                        name
                      )
                    ),
                    jsx(SelectItem, {
                      value: 'all',
                      children: 'all — status, neighbours, owner, clock'
                    })
                  ]
                })
              ]
            })
          })
        ]
      }),
      jsx(Button, {
        disabled: busy || !adminEnabled,
        onClick: run,
        size: 'sm',
        variant: 'secondary',
        children: busy ? 'Waiting for the mesh…' : 'Run query'
      }),
      failed
        ? jsx(Msg, { tone: 'error', children: result.error })
        : result
          ? jsx('pre', {
              className:
                'mt-2 max-h-[320px] overflow-auto rounded-[3px] border border-(--ui-stroke-tertiary) p-2 font-mono text-[0.7rem] whitespace-pre-wrap break-words text-(--ui-text-secondary)',
              children: JSON.stringify({ results: result.results, errors: result.errors }, null, 2)
            })
          : null
    ]
  })
}

// ── channels on the node ────────────────────────────────────────────────────

function ChannelsSection({ data }) {
  const client = useQueryClient()
  // The editable truth for "bot answers" is .env, which /config reads and
  // writes; the snapshot's copy of it is only as fresh as the running gateway.
  const configQuery = useQuery({ queryKey: ['meshcore', 'config'], queryFn: () => api('/config') })
  const channels = data.channels || {}
  const maxChannels = data.max_channels || 8
  const fromConfig = configQuery.data ? String(configQuery.data.monitor_channels || '') : null
  const snapshotList = ((data.config || {}).monitor_channels || []).map(String)
  // The snapshot's config only changes when the gateway restarts, so a toggle
  // keeps what was just saved here until /config agrees.
  const [savedChannels, setSavedChannels] = React.useState(null)
  const monitored =
    savedChannels ||
    (fromConfig !== null
      ? fromConfig
          .split(',')
          .map(entry => entry.trim())
          .filter(Boolean)
      : snapshotList)
  const used = Object.keys(channels)
  const free = []
  for (let index = 0; index < maxChannels; index += 1) {
    if (!used.includes(String(index))) free.push(String(index))
  }

  const [slot, setSlot] = React.useState('')
  const [name, setName] = React.useState('')
  const [channelKey, setChannelKey] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState(null)
  const [confirming, setConfirming] = React.useState(null)

  // Drop the local override once /config has caught up with it.
  React.useEffect(() => {
    setSavedChannels(null)
  }, [fromConfig])

  const effectiveSlot = slot || free[0] || ''
  const isHashtag = name.trim().charAt(0) === '#'

  // Which channels the bot answers in, written straight to .env: the same key
  // the Settings card edits, so the two never disagree for long.
  const toggleMonitored = index => {
    const slotIndex = String(index)
    const next = monitored.includes(slotIndex)
      ? monitored.filter(entry => entry !== slotIndex)
      : [...monitored, slotIndex].sort((a, b) => Number(a) - Number(b))
    setSavedChannels(next)
    setBusy(true)
    post('/config', { monitor_channels: next.join(',') })
      .then(() => {
        setMessage(
          `Channel ${slotIndex} ${next.includes(slotIndex) ? 'added to' : 'removed from'} the bot's channels. Restart the gateway to apply.`
        )
        client.invalidateQueries({ queryKey: ['meshcore', 'config'] })
      })
      .catch(error => {
        setSavedChannels(null)
        setMessage(`Not saved: ${errText(error)}`)
      })
      .then(() => setBusy(false))
  }

  const finish = result => {
    setBusy(false)
    if (result.success === false || result.error) {
      setMessage(`Failed: ${result.error || 'unknown error'}`)
      return
    }
    let text = result.name
      ? `Channel ${result.index} set to ${result.name}.`
      : `Channel ${result.index} removed.`
    if (result.channel_key) {
      text += ` Private key (share it with members): ${result.channel_key}`
    }
    if (result.hint) text += ` ${result.hint}`
    setMessage(text)
  }

  const waitFor = requestId => {
    let tries = 0
    const handle = setInterval(() => {
      tries += 1
      api(`/admin/result?request_id=${encodeURIComponent(requestId)}`)
        .then(response => {
          if (response.status === 'complete') {
            clearInterval(handle)
            finish(response.result || {})
          } else if (tries > 30) {
            clearInterval(handle)
            setBusy(false)
            setMessage('No answer from the gateway yet')
          }
        })
        .catch(error => {
          clearInterval(handle)
          setBusy(false)
          setMessage(errText(error))
        })
    }, 1000)
  }

  const add = () => {
    setBusy(true)
    setMessage('Updating the node…')
    post('/channels', {
      index: Number(effectiveSlot),
      name: name.trim(),
      channel_key: isHashtag ? '' : channelKey.trim()
    })
      .then(response => {
        setName('')
        setChannelKey('')
        setSlot('')
        waitFor(response.request_id)
      })
      .catch(error => {
        setBusy(false)
        setMessage(errText(error))
      })
  }

  const remove = index => {
    setConfirming(null)
    setBusy(true)
    setMessage('Updating the node…')
    post('/channels/remove', { index: Number(index) })
      .then(response => waitFor(response.request_id))
      .catch(error => {
        setBusy(false)
        setMessage(errText(error))
      })
  }

  return jsxs(Section, {
    title: 'Channels',
    icon: '📻',
    aside: jsx(Badge, { variant: 'muted', size: 'xs', children: `${used.length}/${maxChannels}` }),
    children: [
      jsxs('table', {
        className: 'w-full border-collapse text-[0.72rem]',
        children: [
          jsx('thead', {
            children: jsx('tr', {
              className: 'text-(--ui-text-tertiary)',
              children: ['#', 'Name', 'Bot answers', ''].map((label, position) =>
                jsx(
                  'th',
                  { className: 'px-1 py-1 text-left font-medium', children: label },
                  `${label || 'actions'}-${position}`
                )
              )
            })
          }),
          jsx('tbody', {
            children: used.length
              ? used.map(index =>
                  jsxs(
                    'tr',
                    {
                      className: 'border-b border-(--ui-stroke-quaternary) last:border-0',
                      children: [
                        jsx('td', {
                          className: 'px-1 py-0.5 text-(--ui-text-tertiary)',
                          children: index
                        }),
                        jsx('td', { className: 'px-1 py-0.5', children: channels[index] }),
                        jsx('td', {
                          className: 'px-1 py-0.5',
                          children: jsx(Tip, {
                            label: monitored.includes(String(index))
                              ? 'The bot answers here (click to stop)'
                              : 'The bot is silent here (click to answer)',
                            children: jsx(Checkbox, {
                              checked: monitored.includes(String(index)),
                              disabled: busy,
                              onCheckedChange: () => toggleMonitored(index)
                            })
                          })
                        }),
                        jsx('td', {
                          className: 'px-1 py-0.5',
                          children:
                            confirming === index
                              ? jsxs('span', {
                                  className: 'flex items-center gap-1',
                                  children: [
                                    jsx(Button, {
                                      onClick: () => remove(index),
                                      size: 'micro',
                                      variant: 'destructiveOutline',
                                      children: 'Remove'
                                    }),
                                    jsx(Button, {
                                      onClick: () => setConfirming(null),
                                      size: 'micro',
                                      variant: 'text',
                                      children: 'Cancel'
                                    })
                                  ]
                                })
                              : jsx(Button, {
                                  disabled: busy || !data.connected,
                                  onClick: () => setConfirming(index),
                                  size: 'micro',
                                  variant: 'text',
                                  children: 'Remove'
                                })
                        })
                      ]
                    },
                    index
                  )
                )
              : jsx('tr', {
                  children: jsx('td', {
                    className: 'px-1 py-2 text-(--ui-text-tertiary)',
                    colSpan: 4,
                    children: 'No channels on this node yet.'
                  })
                })
          })
        ]
      }),
      jsxs('div', {
        className: 'mt-3 grid items-end gap-2 sm:grid-cols-[5rem_1fr_auto]',
        children: [
          jsx(Field, {
            label: 'Slot',
            children: jsxs(Select, {
              value: effectiveSlot,
              onValueChange: setSlot,
              disabled: busy || !data.connected,
              children: [
                jsx(SelectTrigger, {
                  className: 'w-full',
                  children: jsx(SelectValue, { placeholder: '—' })
                }),
                jsx(SelectContent, {
                  children: (free.length ? free : used).map(index =>
                    jsx(
                      SelectItem,
                      {
                        value: index,
                        children: channels[index] ? `${index} (replace)` : index
                      },
                      index
                    )
                  )
                })
              ]
            })
          }),
          jsx(Field, {
            label: 'Add a channel',
            children: jsx(Input, {
              placeholder: '#hashtag or private channel name',
              value: name,
              onChange: event => setName(event.target.value)
            })
          }),
          jsx(Button, {
            disabled: busy || !data.connected || !name.trim() || effectiveSlot === '',
            onClick: add,
            size: 'sm',
            variant: 'secondary',
            children: 'Save to node'
          })
        ]
      }),
      !isHashtag && name.trim()
        ? jsx('div', {
            className: 'mt-2',
            children: jsx(Field, {
              label: 'Private channel key',
              hint: '32 hex characters. Leave empty to create a new channel.',
              children: jsx(Input, {
                className: 'font-mono',
                placeholder: '0123456789abcdef0123456789abcdef',
                value: channelKey,
                onChange: event => setChannelKey(event.target.value)
              })
            })
          })
        : null,
      jsx(Msg, {
        children:
          'Hashtag channels get their key from the exact name, so match the spelling and case others use. Settings chooses which channels the bot answers in.'
      }),
      jsx(Msg, { children: message })
    ]
  })
}

// ── settings ────────────────────────────────────────────────────────────────

const NODE_FIELDS = [
  { key: 'host', label: 'Node IP or hostname', hint: '192.168.1.50, or serial:/dev/ttyUSB0' },
  { key: 'port', label: 'TCP port', hint: '5000' }
]

const TARGET_FIELDS = [
  { key: 'home_channel', label: 'Home channel', hint: 'Startup notice and cron jobs: dm:3d22d2f1b71e or channel:1' },
  { key: 'watch_notify', label: 'Repeater watch alerts go to', hint: 'Empty = the home channel' }
]

const BEHAVIOUR_FIELDS = [
  { key: 'monitor_channels', label: 'Channels to answer in (indexes)', hint: '1,2' },
  { key: 'require_mention', label: 'Channels that need an @mention', hint: 'true = all, or 0,2' },
  { key: 'group_allowed_chats', label: 'Channels anyone may use', hint: 'channel:1,channel:2' },
  { key: 'admin_channels', label: 'Trusted admin channels', hint: 'e.g. 3' },
  { key: 'admin_nodes', label: 'Admin node pubkeys (12+ hex chars)', hint: 'a1b2c3d4e5f6' },
  { key: 'allowed_users', label: 'Allowed DM senders (12+ hex chars)', hint: 'a1b2c3d4e5f6,…' },
  {
    key: 'public_toolsets',
    label: 'Whole toolsets for everyone else',
    hint: 'meshcore,web (default). Pick single tools under Public access.'
  }
]

const TOGGLES = [
  { key: 'enable_dms', label: 'Answer direct messages' },
  { key: 'allow_all_users', label: 'Allow everyone (development only)' }
]

/** What is wrong with a value, or null. Mirrors the backend's CONFIG_FIELDS rules. */
function configError(key, raw) {
  const text = String(raw == null ? '' : raw).trim()
  if (key === 'port' && !(/^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535)) {
    return 'A TCP port between 1 and 65535.'
  }
  if (key === 'admin_nodes' || key === 'allowed_users') {
    for (const entry of splitList(text)) {
      if (!/^[0-9a-fA-F]{12,64}$/.test(entry)) return `“${entry}” is not 12–64 hex characters.`
    }
  }
  if (key === 'monitor_channels' || key === 'admin_channels' || key === 'require_mention') {
    if (!(key === 'require_mention' && text === 'true')) {
      for (const entry of splitList(text)) {
        if (!/^\d{1,3}$/.test(entry)) return `“${entry}” is not a channel index.`
      }
    }
  }
  if (key === 'home_channel' || key === 'watch_notify') {
    if (text && !/^(?:channel:\d{1,3}|dm:[0-9a-f]{8,64})$/.test(text)) {
      return 'Use channel:<index> or dm:<pubkey prefix>.'
    }
  }
  return null
}

/** Toggle chips: pick from known options; any other saved value stays as a chip. */
function ChipPicker({ options, selected, onChange, empty }) {
  const known = new Set(options.map(option => option.value))
  const extras = selected
    .filter(value => !known.has(value))
    .map(value => ({ value, label: `${value} (not known)`, extra: true }))
  const all = [...options, ...extras]
  if (!all.length) return jsx('span', { className: cn(HINT, 'block'), children: empty || 'Nothing to pick yet.' })
  const toggle = value => {
    const next = selected.includes(value)
      ? selected.filter(entry => entry !== value)
      : [...selected, value]
    onChange(next)
  }
  return jsx('div', {
    className: 'flex flex-wrap gap-1',
    children: all.map(option =>
      jsx(
        'button',
        {
          type: 'button',
          'aria-pressed': selected.includes(option.value),
          className: cn(
            'cursor-pointer rounded-full border px-2 py-0.5 text-[0.7rem]',
            selected.includes(option.value)
              ? 'border-(--ui-accent) bg-(--ui-accent-soft) text-(--ui-text-primary)'
              : 'border-(--ui-stroke-quaternary) text-(--ui-text-secondary) hover:text-(--ui-text-primary)',
            option.extra && 'italic'
          ),
          onClick: () => toggle(option.value),
          children: option.label
        },
        option.value
      )
    )
  })
}

function ConfigSection({ connected, data }) {
  const client = useQueryClient()
  const configQuery = useQuery({ queryKey: ['meshcore', 'config'], queryFn: () => api('/config') })
  const metaQuery = useQuery({ queryKey: ['meshcore', 'config-meta'], queryFn: () => api('/config/meta') })
  const contactsQuery = useQuery({
    queryKey: ['meshcore', 'contacts'],
    queryFn: () => api('/contacts'),
    enabled: connected
  })
  const [edits, setEdits] = React.useState({})
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState(null)
  const [advanced, setAdvanced] = React.useState(false)

  const config = configQuery.data || null
  const meta = (metaQuery.data && metaQuery.data.fields) || {}
  const channels = data.channels || {}
  const people = ((contactsQuery.data && contactsQuery.data.contacts) || []).filter(
    contact => contact.type === 'client'
  )
  const everyone = (contactsQuery.data && contactsQuery.data.contacts) || []

  const value = key => (Object.prototype.hasOwnProperty.call(edits, key) ? edits[key] : String(config[key] || ''))
  const set = (key, next) => setEdits(current => ({ ...current, [key]: next }))
  const dirty = key => Object.prototype.hasOwnProperty.call(edits, key)
  const error = key => (dirty(key) ? configError(key, edits[key]) : null)

  const envOf = key => (meta[key] && meta[key].env) || ''
  const hintOf = field => (envOf(field.key) ? `${field.hint} · ${envOf(field.key)}` : field.hint)
  const labelOf = field => (dirty(field.key) ? `${field.label} · unsaved` : field.label)

  const channelOptions = Object.keys(channels).map(index => ({
    value: String(index),
    label: `${index} · ${channels[index]}`
  }))
  const contactOptions = everyone.map(contact => ({
    value: String(contact.pubkey_prefix),
    label: contact.name || String(contact.pubkey_prefix)
  }))

  const invalid = Object.keys(edits).filter(key => configError(key, edits[key]))

  // Every save carries only the keys that changed, so untouched fields keep
  // whatever .env already had.
  const save = () => {
    if (!Object.keys(edits).length || invalid.length) return
    setBusy(true)
    post('/config', edits)
      .then(() => {
        setEdits({})
        setMessage('Saved. Restart the gateway to apply.')
        return configQuery.refetch()
      })
      .catch(caught => setMessage(`Not saved: ${errText(caught)}`))
      .then(() => setBusy(false))
  }

  const test = () => {
    setBusy(true)
    setMessage('Testing connection…')
    post('/test-connection', { host: value('host'), port: value('port') })
      .then(response => {
        if (response.skipped) {
          setMessage(`${response.message}, so there is nothing to test (and a test would knock it off).`)
        } else if (response.success) {
          setMessage(
            `✅ Reached ${response.node_name || 'the node'} (${response.pubkey_prefix}) at ${response.host}:${response.port} in ${response.ms} ms.`
          )
        } else {
          setMessage(`❌ ${response.host}:${response.port}: ${response.error}`)
        }
      })
      .catch(caught => setMessage(errText(caught)))
      .then(() => setBusy(false))
  }

  const restart = () => {
    setBusy(true)
    post('/restart')
      .then(() => setMessage('Restart requested.'))
      .catch(caught => setMessage(errText(caught)))
      .then(() => setBusy(false))
  }

  // Keys in a pubkey list that match none of the node's contacts.
  const strangers = key => {
    if (!everyone.length || (key !== 'admin_nodes' && key !== 'allowed_users')) return []
    return splitList(value(key)).filter(
      entry => !everyone.some(contact => String(contact.pubkey).indexOf(entry.toLowerCase()) === 0)
    )
  }

  const errorLine = key =>
    error(key) ? jsx('span', { className: cn(WARN, 'mt-1 block'), children: error(key) }) : null

  const warnLine = key => {
    const odd = strangers(key)
    return odd.length
      ? jsx('span', {
          className: cn(WARN, 'mt-1 block'),
          children: `⚠️ Not in the node’s contacts: ${odd.join(', ')}`
        })
      : null
  }

  const textField = field =>
    jsx(
      'div',
      {
        children: jsxs(Field, {
          label: labelOf(field),
          hint: hintOf(field),
          children: [
            jsx(Input, {
              value: value(field.key),
              onChange: event => set(field.key, event.target.value)
            }),
            errorLine(field.key),
            warnLine(field.key)
          ]
        })
      },
      field.key
    )

  const chipField = field =>
    jsx(
      'div',
      {
        children: jsxs(Field, {
          label: labelOf(field),
          hint: hintOf(field),
          children: [
            jsx(ChipPicker, {
              options: field.key === 'admin_channels' || field.key === 'monitor_channels'
                ? channelOptions
                : contactOptions,
              selected: splitList(value(field.key)),
              onChange: next =>
                set(
                  field.key,
                  next
                    .slice()
                    .sort((a, b) =>
                      field.key === 'admin_channels' || field.key === 'monitor_channels'
                        ? Number(a) - Number(b)
                        : a.localeCompare(b)
                    )
                    .join(',')
                ),
              empty:
                field.key === 'admin_channels' || field.key === 'monitor_channels'
                  ? 'The node has not reported its channels yet.'
                  : 'The node has no contacts yet.'
            }),
            errorLine(field.key),
            warnLine(field.key)
          ]
        })
      },
      field.key
    )

  // Pubkey lists are picked from contacts, not typed: chips for what is
  // already trusted, and one dropdown to add another (a sparse mesh can have
  // hundreds of contacts, so they do not all become chips).
  const peopleField = field => {
    const selected = splitList(value(field.key))
    const labelOfValue = entry => {
      const match = everyone.find(contact =>
        String(contact.pubkey).toLowerCase().startsWith(String(entry).toLowerCase())
      )
      return match ? match.name || String(match.pubkey_prefix) : `${entry} (not a contact)`
    }
    const addable = everyone.filter(
      contact => !selected.some(entry => String(contact.pubkey).toLowerCase().startsWith(String(entry).toLowerCase()))
    )
    const remove = entry => set(field.key, selected.filter(keep => keep !== entry).join(','))
    return jsx(
      'div',
      {
        children: jsxs(Field, {
          label: labelOf(field),
          hint: hintOf(field),
          children: [
            selected.length
              ? jsx('div', {
                  className: 'mb-1 flex flex-wrap gap-1',
                  children: selected.map(entry =>
                    jsx(
                      'button',
                      {
                        type: 'button',
                        className:
                          'cursor-pointer rounded-full border border-(--ui-stroke-quaternary) px-2 py-0.5 text-[0.7rem] text-(--ui-text-secondary) hover:text-(--ui-red)',
                        title: 'Remove',
                        onClick: () => remove(entry),
                        children: `${labelOfValue(entry)} ×`
                      },
                      entry
                    )
                  )
                })
              : null,
            addable.length
              ? jsxs(Select, {
                  value: '',
                  onValueChange: next => next && set(field.key, [...selected, next].join(',')),
                  children: [
                    jsx(SelectTrigger, {
                      className: 'w-56',
                      children: jsx(SelectValue, { placeholder: 'Add a contact…' })
                    }),
                    jsx(SelectContent, {
                      children: addable.map(contact =>
                        jsx(
                          SelectItem,
                          {
                            value: String(contact.pubkey_prefix),
                            children: `${contact.name || contact.pubkey_prefix} (${contact.type})`
                          },
                          contact.pubkey
                        )
                      )
                    })
                  ]
                })
              : null,
            errorLine(field.key),
            warnLine(field.key)
          ]
        })
      },
      field.key
    )
  }

  const mentionField = field => {
    const current = value(field.key)
    const all = current === 'true'
    const selected = all ? [] : splitList(current)
    return jsx(
      'div',
      {
        children: jsxs(Field, {
          label: labelOf(field),
          hint: hintOf(field),
          children: [
            jsx(ChipPicker, {
              options: [
                { value: 'true', label: 'Every channel (@mention everywhere)' },
                ...channelOptions.filter(option => option.value !== 'true')
              ],
              selected: all ? ['true'] : selected,
              onChange: next => {
                if (next.includes('true') && !all) return set(field.key, 'true')
                const withoutAll = next.filter(entry => entry !== 'true')
                set(field.key, withoutAll.length ? withoutAll.join(',') : '')
              }
            }),
            errorLine(field.key)
          ]
        })
      },
      field.key
    )
  }

  const targetField = field => {
    const current = String(value(field.key) || '')
      .trim()
      .toLowerCase()
    const unknown =
      current.indexOf('dm:') === 0 &&
      people.length > 0 &&
      !people.some(contact => String(contact.pubkey).indexOf(current.slice(3)) === 0)
    return jsx(
      'div',
      {
        children: jsxs(Field, {
          label: labelOf(field),
          hint: hintOf(field),
          children: [
            jsxs('div', {
              className: 'flex gap-1.5',
              children: [
                jsx(Input, {
                  className: 'flex-1',
                  value: value(field.key),
                  onChange: event => set(field.key, event.target.value)
                }),
                people.length
                  ? jsxs(Select, {
                      value: '',
                      onValueChange: next => next && set(field.key, next),
                      children: [
                        jsx(SelectTrigger, {
                          className: 'w-44',
                          children: jsx(SelectValue, { placeholder: 'Pick a contact…' })
                        }),
                        jsx(SelectContent, {
                          children: people.map(contact =>
                            jsx(
                              SelectItem,
                              {
                                value: `dm:${contact.pubkey_prefix}`,
                                children: `${contact.name} (${String(contact.pubkey_prefix).slice(0, 6)})`
                              },
                              contact.pubkey
                            )
                          )
                        })
                      ]
                    })
                  : null
              ]
            }),
            errorLine(field.key),
            unknown
              ? jsx('span', {
                  className: cn(WARN, 'mt-1 block'),
                  children: '⚠️ That key is not in the node’s contacts, so messages to it go nowhere.'
                })
              : null
          ]
        })
      },
      field.key
    )
  }

  const toggleField = toggle =>
    jsxs(
      'label',
      {
        className: 'flex items-center gap-1.5 text-xs text-(--ui-text-secondary)',
        children: [
          jsx(Checkbox, {
            checked:
              String(value(toggle.key)).toLowerCase() === 'true' ||
              (toggle.key === 'enable_dms' && value(toggle.key) === ''),
            onCheckedChange: checked => set(toggle.key, checked ? 'true' : 'false')
          }),
          jsx('span', { children: toggle.label })
        ]
      },
      toggle.key
    )

  const group = (title, children) =>
    jsxs('div', {
      children: [
        jsx('div', { className: cn(HEADING, 'mt-4'), children: title }),
        jsx('div', { className: 'grid gap-2 sm:grid-cols-2', children })
      ]
    })

  const body = () => {
    if (configQuery.error) return jsx(Msg, { tone: 'error', children: errText(configQuery.error) })
    if (!config) return jsx(Msg, { children: 'Loading…' })
    return jsxs('div', {
      children: [
        jsx('div', { className: HEADING, children: 'Node connection' }),
        jsxs('div', {
          className: 'grid gap-2 sm:grid-cols-2',
          children: [
            ...NODE_FIELDS.map(textField),
            jsx('div', {
              className: 'flex items-end',
              children: jsx(Button, {
                disabled: busy || !value('host'),
                onClick: test,
                size: 'sm',
                variant: 'outline',
                children: 'Test connection'
              })
            })
          ]
        }),
        group('Channels', [
          chipField({ key: 'monitor_channels', label: BEHAVIOUR_FIELDS[0].label, hint: BEHAVIOUR_FIELDS[0].hint }),
          chipField({ key: 'admin_channels', label: BEHAVIOUR_FIELDS[3].label, hint: BEHAVIOUR_FIELDS[3].hint }),
          mentionField({ key: 'require_mention', label: BEHAVIOUR_FIELDS[1].label, hint: BEHAVIOUR_FIELDS[1].hint })
        ]),
        group('People', [
          peopleField({ key: 'admin_nodes', label: BEHAVIOUR_FIELDS[4].label, hint: BEHAVIOUR_FIELDS[4].hint }),
          peopleField({ key: 'allowed_users', label: BEHAVIOUR_FIELDS[5].label, hint: BEHAVIOUR_FIELDS[5].hint })
        ]),
        group('Notifications', TARGET_FIELDS.map(targetField)),
        group('Everyone else', [
          textField({ key: 'group_allowed_chats', label: BEHAVIOUR_FIELDS[2].label, hint: BEHAVIOUR_FIELDS[2].hint }),
          textField({ key: 'public_toolsets', label: BEHAVIOUR_FIELDS[6].label, hint: BEHAVIOUR_FIELDS[6].hint })
        ]),
        jsxs('div', {
          className: 'mt-3 flex flex-wrap gap-3',
          children: TOGGLES.filter(toggle => toggle.key !== 'allow_all_users').map(toggleField)
        }),
        jsxs('div', {
          className: 'mt-4 flex flex-wrap items-center gap-2',
          children: [
            jsx(Button, {
              disabled: busy || !Object.keys(edits).length || invalid.length > 0,
              onClick: save,
              size: 'sm',
              variant: 'default',
              children: invalid.length
                ? `Fix ${invalid.length} field${invalid.length === 1 ? '' : 's'} to save`
                : Object.keys(edits).length
                  ? 'Save'
                  : 'Saved'
            }),
            jsx(Button, {
              disabled: busy || !Object.keys(edits).length,
              onClick: () => {
                setEdits({})
                setMessage(null)
              },
              size: 'sm',
              variant: 'text',
              children: 'Revert'
            }),
            jsx(Button, {
              disabled: busy,
              onClick: () => {
                setEdits({})
                setMessage(null)
                configQuery.refetch()
              },
              size: 'sm',
              variant: 'text',
              children: 'Reload from disk'
            }),
            jsx(Button, {
              onClick: () => setAdvanced(!advanced),
              size: 'sm',
              variant: 'text',
              children: advanced ? 'Advanced ▾' : 'Advanced ▸'
            })
          ]
        }),
        advanced
          ? jsxs('div', {
              className: 'mt-3 space-y-2',
              children: [
                jsx('div', {
                  className: cn(HEADING, 'font-semibold text-(--ui-text-secondary)'),
                  children: 'Advanced'
                }),
                jsx(Button, {
                  disabled: busy,
                  onClick: restart,
                  size: 'sm',
                  variant: 'secondary',
                  children: 'Restart gateway'
                }),
                TOGGLES.filter(toggle => toggle.key === 'allow_all_users').map(toggleField),
                jsx('span', {
                  className: cn(HINT, 'block'),
                  children:
                    'The Development toggle lets any sender use the bot, including strangers on the mesh. Leave it off outside a bench test.'
                })
              ]
            })
          : null,
        jsx(Msg, { children: message })
      ]
    })
  }

  return jsx(Section, { title: 'Settings', icon: '⚙️', children: body() })
}

// ── public access ───────────────────────────────────────────────────────────

function PublicAccessSection({ connected }) {
  const toolsQuery = useQuery({
    queryKey: ['meshcore', 'tools'],
    queryFn: () => api('/tools'),
    refetchInterval: connected ? 30_000 : false
  })
  const [chosen, setChosen] = React.useState(null)
  const [filter, setFilter] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState(null)

  const data = toolsQuery.data || null
  const saved = splitList(data && data.public_tools)
  const selection = chosen || saved

  const toolsets = (() => {
    const listed = splitList(data && data.public_toolsets)
    return listed.length ? listed : ['meshcore', 'web']
  })()

  const isDirty = selection.slice().sort().join(',') !== saved.slice().sort().join(',')

  const covered = tool =>
    toolsets.includes(tool.toolset) ||
    ((data.allowed || []).includes(tool.name) && !saved.includes(tool.name))

  const toggle = (name, on) => {
    const next = on ? [...selection, name] : selection.filter(entry => entry !== name)
    setChosen(next)
  }

  const save = () => {
    setBusy(true)
    post('/config', { public_tools: selection.join(',') })
      .then(() => {
        setMessage('Saved. Restart the gateway to apply.')
        setChosen(null)
        return toolsQuery.refetch()
      })
      .catch(error => setMessage(`Not saved: ${errText(error)}`))
      .then(() => setBusy(false))
  }

  const renderBadge = tool => {
    if (tool.read_only === true) return jsx(Badge, { variant: 'success', size: 'xs', children: 'read-only' })
    if (tool.read_only === false) {
      return jsx(Badge, { variant: 'destructive', size: 'xs', children: 'can change things' })
    }
    return jsx(Badge, { variant: 'muted', size: 'xs', children: 'not marked' })
  }

  const body = () => {
    if (toolsQuery.error) return jsx(Msg, { tone: 'error', children: errText(toolsQuery.error) })
    if (!data) return jsx(Msg, { children: 'Loading…' })

    const catalog = data.catalog || []
    const needle = filter.trim().toLowerCase()
    const rows = catalog.filter(
      tool =>
        !needle ||
        `${tool.name} ${tool.toolset} ${tool.description || ''}`.toLowerCase().includes(needle)
    )
    const groups = {}
    rows.forEach(tool => {
      const key = tool.toolset || 'other'
      groups[key] = groups[key] || []
      groups[key].push(tool)
    })
    const risky = selection.filter(name => {
      const tool = catalog.find(entry => entry.name === name)
      return !tool || tool.read_only !== true
    })

    return jsxs('div', {
      children: [
        jsx('div', {
          className: NOTE,
          children: `Tools anyone who is not an admin may use, in DMs and public channels. Admins always get everything. Whole toolsets open now: ${toolsets.join(', ')} (set in Settings).`
        }),
        catalog.length
          ? jsx('div', {
              className: 'mt-2',
              children: jsx(Input, {
                placeholder: 'Filter tools…',
                value: filter,
                onChange: event => setFilter(event.target.value)
              })
            })
          : jsx(Msg, {
              children: connected
                ? 'The gateway has not published its tool list yet. Give it a minute after a restart.'
                : 'The gateway is not running, so there is no tool list to pick from.'
            }),
        jsx('div', {
          className: 'mt-2 max-h-[340px] overflow-auto',
          children: Object.keys(groups)
            .sort()
            .map(group =>
              jsxs(
                'div',
                {
                  className: 'mb-2',
                  children: [
                    jsx('div', {
                      className: 'mb-1 text-[0.7rem] font-medium text-(--ui-text-tertiary)',
                      children: group
                    }),
                    ...groups[group].map(tool => {
                      const alreadyCovered = covered(tool)
                      return jsxs(
                        'label',
                        {
                          className: 'flex items-baseline gap-1.5 py-0.5 text-[0.72rem]',
                          title: tool.description || '',
                          children: [
                            jsx(Checkbox, {
                              checked: alreadyCovered || selection.includes(tool.name),
                              disabled: alreadyCovered,
                              onCheckedChange: on => toggle(tool.name, on)
                            }),
                            jsx('span', { className: 'font-mono text-[0.7rem]', children: tool.name }),
                            renderBadge(tool),
                            alreadyCovered
                              ? jsx('span', {
                                  className: 'text-(--ui-text-quaternary)',
                                  children: `via ${tool.toolset}`
                                })
                              : null
                          ]
                        },
                        tool.name
                      )
                    })
                  ]
                },
                group
              )
            )
        }),
        risky.length
          ? jsx(Msg, {
              tone: 'error',
              children: `⚠️ Not marked read-only, so strangers could use these to change things: ${risky.join(', ')}`
            })
          : null,
        jsxs('div', {
          className: 'mt-3 flex items-center gap-2',
          children: [
            jsx(Button, {
              disabled: busy || !isDirty,
              onClick: save,
              size: 'sm',
              variant: 'default',
              children: 'Save'
            }),
            jsx(Button, {
              disabled: busy,
              onClick: () => {
                setChosen(null)
                setMessage(null)
                toolsQuery.refetch()
              },
              size: 'sm',
              variant: 'text',
              children: 'Revert'
            })
          ]
        }),
        jsx(Msg, { children: message })
      ]
    })
  }

  return jsx(Section, { title: 'Public access', icon: '🔓', children: body() })
}

// ── shared actions ──────────────────────────────────────────────────────────

function sendAdvert() {
  return post('/advert').then(
    () => host.notify({ kind: 'info', message: 'MeshCore advert queued' }),
    error => host.notify({ kind: 'error', message: `Advert failed: ${errText(error)}` })
  )
}

// ── Settings ▸ Plugins entry ────────────────────────────────────────────────

function MeshCoreSettings() {
  const status = useLiveStatus()
  const data = status.data || {}
  const node = data.node || {}
  const connected = !!data.connected

  const row = (title, description, action) =>
    jsx(ListRow, { title, description, action })

  return jsxs('div', {
    children: [
      row(
        'Connection',
        data.host ? `${data.host}:${data.port}${data.profile ? ` · profile ${data.profile}` : ''}` : 'No node configured',
        jsx(Badge, {
          variant: connected ? 'success' : data.fresh === false ? 'warn' : 'destructive',
          children: connected ? 'Connected' : 'Disconnected'
        })
      ),
      row('Node', node.name ? `${node.name} · ${node.pubkey_prefix}` : 'The gateway has not read the node yet'),
      row(
        'Contacts',
        data.contacts ? `${dash(data.contacts.total)} known (${dash(data.contacts.repeaters)} repeaters)` : null,
        jsx(Button, {
          onClick: () => host.navigate(PAGE_PATH),
          size: 'xs',
          variant: 'text',
          children: 'Open page'
        })
      ),
      row(
        'Flood advert',
        'Announce this node to the mesh again.',
        jsx(Button, {
          disabled: !connected,
          onClick: () => sendAdvert(),
          size: 'xs',
          variant: 'secondary',
          children: 'Send'
        })
      ),
      row(
        'Virtual mesh map',
        'The status bar chip shows the link; the page shows the rest.',
        jsx(Button, {
          onClick: () => host.navigate(PAGE_PATH),
          size: 'xs',
          variant: 'text',
          children: 'MeshCore'
        })
      )
    ]
  })
}

// ── page ────────────────────────────────────────────────────────────────────

function MeshCorePage() {
  const status = useLiveStatus()
  const data = status.data || null
  const connected = !!(data && data.connected)
  const adminEnabled = !!((data && data.config && data.config.admin_enabled) || false)

  if (!data) {
    return jsxs('div', {
      className: 'flex h-full flex-col p-3',
      children: [
        jsxs('div', {
          className: cn(CARD, 'flex items-center gap-2'),
          children: [
            jsx(Codicon, { name: 'radio-tower', size: '1rem' }),
            jsx('span', {
              className: 'text-xs text-(--ui-text-secondary)',
              children: status.error
                ? `Dashboard backend unavailable: ${errText(status.error)}`
                : 'Loading MeshCore…'
            })
          ]
        })
      ]
    })
  }

  const node = data.node || {}
  const profile = data.profile ? ` · profile ${data.profile}` : ''

  return jsxs('div', {
    className: 'flex h-full flex-col overflow-hidden',
    children: [
      jsxs('header', {
        className:
          'flex shrink-0 items-center gap-2 border-b border-(--ui-stroke-tertiary) px-3 py-2',
        children: [
          jsx(Codicon, { name: 'radio-tower', size: '1rem' }),
          jsx('span', { className: 'text-xs font-medium text-(--ui-text-primary)', children: 'MeshCore' }),
          jsx('span', {
            className: 'truncate text-[0.7rem] text-(--ui-text-tertiary)',
            children: `${node.name || 'no node'}${profile}`
          }),
          status.isFetching
            ? jsx('span', { className: 'text-[0.7rem] text-(--ui-text-quaternary)', children: '·' })
            : null,
          jsxs('div', {
            className: 'ml-auto flex items-center gap-1.5',
            children: [
              jsx(Button, {
                onClick: () => status.refetch(),
                size: 'xs',
                variant: 'ghost',
                children: 'Refresh'
              })
            ]
          })
        ]
      }),
      jsx('div', {
        className: 'min-h-0 flex-1 overflow-auto p-3',
        children: jsxs('div', {
          className: 'grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(340px,1fr))]',
          children: [
            jsx(StatusSection, { data }),
            jsx(AdminSection, { adminEnabled }),
            jsx(ChannelsSection, { data }),
            jsx(ConfigSection, { connected, data }),
            jsx(PublicAccessSection, { connected }),
            jsx(ContactsSection, { connected })
          ]
        })
      })
    ]
  })
}

// ── status bar ──────────────────────────────────────────────────────────────

function MeshCoreChip() {
  const status = useLiveStatus()
  const data = status.data

  if (!data) return null

  const connected = !!data.connected
  const tone = connected ? 'var(--ui-green)' : data.fresh === false ? 'var(--ui-yellow)' : 'var(--ui-red)'
  const nodeName = (data.node && data.node.name) || 'MeshCore'

  return jsx(Tip, {
    label: connected
      ? `${nodeName}: connected to ${data.host}:${data.port}${data.profile ? ` (profile ${data.profile})` : ''}`
      : data.last_error
        ? `${nodeName}: ${data.last_error.message}`
        : `${nodeName}: gateway not connected`,
    children: jsxs('button', {
      className:
        'inline-flex h-full cursor-pointer items-center gap-1 px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) transition-colors hover:bg-(--chrome-action-hover) hover:text-foreground',
      onClick: () => host.navigate(PAGE_PATH),
      type: 'button',
      children: [
        jsx('span', {
          'aria-hidden': true,
          className: 'size-1.5 rounded-full',
          style: { background: tone },
          title: connected ? 'connected' : 'disconnected'
        }),
        jsx(Codicon, { name: 'radio-tower', size: '0.7rem' }),
        jsx('span', { className: 'max-w-24 truncate', children: nodeName })
      ]
    })
  })
}

// ── plugin ──────────────────────────────────────────────────────────────────

const plugin = {
  id: PLUGIN_ID,
  name: 'MeshCore',
  description: 'LoRa mesh radio platform — node status, contacts, channels, remote repeater queries and settings.',
  defaultEnabled: false,
  register(ctx) {
    rest = ctx.rest
    storage = ctx.storage
    socket = typeof ctx.socket === 'function' ? ctx.socket : null
    clipboard =
      ctx.os && typeof ctx.os.writeClipboard === 'function'
        ? text => ctx.os.writeClipboard(text)
        : null

    ctx.onDispose(() => {
      rest = null
      clipboard = null
      storage = null
      socket = null
    })

    ctx.registerMany([
      {
        id: 'page',
        area: ROUTES_AREA,
        data: { path: PAGE_PATH },
        render: () => jsx(MeshCorePage, {})
      },
      {
        id: 'nav',
        area: SIDEBAR_NAV_AREA,
        order: 60,
        data: { path: PAGE_PATH, label: 'MeshCore', codicon: 'radio-tower' }
      },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: {
          id: 'meshcore.open',
          label: 'Open MeshCore',
          keywords: ['meshcore', 'mesh', 'lora', 'radio', 'node', 'repeater', 'channels'],
          run: () => host.navigate(PAGE_PATH)
        }
      },
      {
        id: 'open-key',
        area: KEYBINDS_AREA,
        data: {
          id: 'meshcore.open',
          category: 'view',
          defaults: ['mod+alt+m'],
          label: 'Open MeshCore',
          run: () => host.navigate(PAGE_PATH)
        }
      },
      {
        id: 'advert-key',
        area: KEYBINDS_AREA,
        data: {
          id: 'meshcore.advert',
          category: 'view',
          defaults: ['mod+alt+a'],
          label: 'MeshCore: send flood advert',
          run: () => sendAdvert()
        }
      },
      {
        id: 'chip',
        area: STATUSBAR_AREAS.right,
        order: 70,
        render: () => jsx(MeshCoreChip, {})
      }
    ])

    ctx.registerSettingsPage?.({
      id: 'meshcore',
      title: 'MeshCore',
      icon: 'radio-tower',
      render: () => jsx(MeshCoreSettings, {})
    })
  }
}

export default plugin
