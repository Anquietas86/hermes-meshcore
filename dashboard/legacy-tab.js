/**
 * MeshCore — legacy web dashboard tab (`hermes dashboard`).
 *
 * The MeshCore panel is a Hermes Desktop plugin now: `desktop/plugin.js`
 * registers the `/meshcore` page, its sidebar row and its status-bar chip
 * against the Desktop Plugin SDK. The legacy dashboard (`hermes dashboard`)
 * cannot render that SDK, and it is itself deprecated and slated for removal,
 * so this bundle registers nothing but a pointer to where the panel went.
 *
 * The Python backend is unchanged and shared: both surfaces call the same
 * routes under `/api/plugins/meshcore-platform/`, served by `plugin_api.py`.
 */
(function () {
  'use strict'
  var SDK = window.__HERMES_PLUGIN_SDK__
  if (!SDK || !window.__HERMES_PLUGINS__) return

  var React = SDK.React
  var h = React.createElement
  var C = SDK.components

  function Moved() {
    return h(
      C.Card,
      null,
      h(
        C.CardContent,
        null,
        h('h3', { style: { fontSize: '.95rem', fontWeight: 600, margin: '0 0 .5rem' } }, '📡 MeshCore'),
        h(
          'p',
          { style: { fontSize: '.85rem', margin: '0 0 .5rem' } },
          'This panel is a Hermes Desktop plugin now. Open Hermes Desktop and choose ',
          h('strong', null, 'MeshCore'),
          ' in the sidebar (or press ⌘K and run “Open MeshCore”).'
        ),
        h(
          'p',
          { style: { fontSize: '.8rem', margin: 0, opacity: 0.75 } },
          'First time? Enable it in Capabilities ▸ Plugins (Hermes Market ▸ Plugins in the redesign). ',
          'The web dashboard is deprecated and will be removed, so this page carries no controls.'
        )
      )
    )
  }

  window.__HERMES_PLUGINS__.register('meshcore-platform', Moved)
})()
