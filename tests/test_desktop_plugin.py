"""The two plugin halves agree: manifest, backend routes, desktop page.

Desktop half = ``desktop/plugin.js`` (loaded uncompiled by the Hermes Desktop
runtime, so it may import only ``@hermes/plugin-sdk``, ``react`` and
``react/jsx-runtime``). Python half = ``dashboard/plugin_api.py``, mounted at
``/api/plugins/meshcore-platform/``. Nothing here runs a browser: these are the
invariants that break silently when a route is renamed or a file moves.
"""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = ROOT / "desktop" / "plugin.js"
MANIFEST = ROOT / "dashboard" / "manifest.json"
BACKEND = ROOT / "dashboard" / "plugin_api.py"
PLUGIN_YAML = ROOT / "plugin.yaml"

ALLOWED_IMPORTS = {"@hermes/plugin-sdk", "react", "react/jsx-runtime"}


def manifest():
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def yaml_field(key):
    for line in PLUGIN_YAML.read_text(encoding="utf-8").splitlines():
        if line.startswith(f"{key}:"):
            return line.split(":", 1)[1].strip().strip('"').strip("'")
    return None


class DesktopPluginTests(unittest.TestCase):
    def test_desktop_half_exists(self):
        self.assertTrue(DESKTOP.is_file(), "desktop/plugin.js is the Desktop SDK half")

    def test_imports_are_sdk_react_and_nothing_else(self):
        source = DESKTOP.read_text(encoding="utf-8")
        specifiers = set(re.findall(r"""^\s*(?:import|export)[^'\"]*from\s*['"]([^'\"]+)['"]""",
                                    source, re.MULTILINE))
        self.assertTrue(specifiers, "expected imports")
        self.assertEqual(specifiers - ALLOWED_IMPORTS, set(),
                         "the runtime resolves only @hermes/plugin-sdk, react and react/jsx-runtime")

    def test_plugin_id_matches_package_name(self):
        source = DESKTOP.read_text(encoding="utf-8")
        declared = re.search(r"const PLUGIN_ID = '([^']+)'", source)
        if declared is None:
            self.fail("PLUGIN_ID constant is missing")
        plugin_id = declared.group(1)
        # Hermes installs a plugin into ~/.hermes/plugins/<plugin.yaml name> and
        # copies desktop/plugin.js to desktop-plugins/<same name>, where the
        # loader requires the folder to equal the id. A CI checkout is named
        # after the repository instead, so pin the manifests, not the checkout.
        self.assertEqual(plugin_id, manifest()["name"])
        self.assertEqual(plugin_id, yaml_field("name"))

    def test_desktop_half_is_opt_in(self):
        source = DESKTOP.read_text(encoding="utf-8")
        self.assertIn("defaultEnabled: false", source,
                      "the desktop half must inventory in Capabilities ▸ Plugins, off until enabled")

    def test_registers_page_nav_palette_and_chip(self):
        source = DESKTOP.read_text(encoding="utf-8")
        for area in ("ROUTES_AREA", "SIDEBAR_NAV_AREA", "PALETTE_AREA", "STATUSBAR_AREAS.right",
                     "KEYBINDS_AREA"):
            self.assertIn(f"area: {area}", source, f"{area} contribution is missing")

    def test_settings_page_and_prefs_are_wired(self):
        source = DESKTOP.read_text(encoding="utf-8")
        self.assertIn("ctx.registerSettingsPage?.(", source,
                      "the Settings ▸ Plugins entry must be feature-detected")
        self.assertIn("ctx.storage", source, "preferences are read through ctx.storage")
        self.assertIn("storage = null", source, "the storage handle is cleared on dispose")
        self.assertIn("ctx.socket", source, "live status is read through ctx.socket")
        self.assertIn("'/events'", source, "the page subscribes to the backend's event stream")
        self.assertIn("'/config/meta'", source, "field hints name the env var behind each key")
        self.assertIn("configError(", source, "settings are validated before they are saved")

    def test_every_rest_path_has_a_backend_route(self):
        source = DESKTOP.read_text(encoding="utf-8")
        called = {
            path.split("?", 1)[0]
            for path in re.findall(r"""(?:api|post)\(\s*[`'"](/[^`'"]*)""", source)
        }
        routes = set(re.findall(r"""@router\.(?:get|post)\("([^"]+)\"""", BACKEND.read_text(encoding="utf-8")))
        self.assertTrue(called, "expected ctx.rest calls")
        self.assertEqual(called - routes, set(),
                         "the desktop half calls a route plugin_api.py does not serve")

    def test_manifest_points_at_files_that_exist(self):
        data = manifest()
        self.assertEqual(data["version"], yaml_field("version"))
        self.assertEqual(data["name"], yaml_field("name"))
        self.assertEqual(data["api"], "plugin_api.py")
        self.assertTrue((MANIFEST.parent / data["api"]).is_file())
        self.assertTrue((MANIFEST.parent / data.get("entry", "dist/index.js")).is_file())

    def test_no_legacy_ui_bundle_is_shipped(self):
        """The React panel moved to desktop/plugin.js; only the pointer tab remains."""
        self.assertFalse((MANIFEST.parent / "dist").exists())
        stub = (MANIFEST.parent / manifest()["entry"]).read_text(encoding="utf-8")
        for token in ("ctx.rest", "fetch(", "/status", "/config"):
            self.assertNotIn(token, stub,
                             "the legacy tab must not grow a second copy of the panel")


if __name__ == "__main__":
    unittest.main()
