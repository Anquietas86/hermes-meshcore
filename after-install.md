# MeshCore plugin installed

1. Point it at your node and pick who may talk to it, in `~/.hermes/.env`:

   ```bash
   MESHCORE_HOST=192.168.1.50
   MESHCORE_ALLOWED_USERS=<your pubkey, or its first 12+ hex chars>
   MESHCORE_ADMIN_NODES=<your pubkey>
   ```

2. Enable the plugin. This loads the radio adapter, its tools, and the backend
   the page talks to (`/api/plugins/meshcore-platform/`):

   ```bash
   hermes plugins enable meshcore-platform
   ```

3. Restart the gateway:

   ```bash
   hermes gateway restart
   ```

4. Turn on the page in Hermes Desktop: **Capabilities ▸ Plugins** (Hermes
   Market ▸ Plugins in the redesign), switch on **MeshCore**, then open
   **MeshCore** in the sidebar — or press ⌘K and run "Open MeshCore". A
   connection dot and the node name also appear in the status bar.

If the page says the dashboard backend is unavailable, the plugin is not in
`plugins.enabled` for that profile. If the sidebar row is missing, the desktop
half is still switched off in Capabilities ▸ Plugins.
