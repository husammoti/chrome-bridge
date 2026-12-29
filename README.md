# Chrome Bridge (MCP)

Control a local or remote Chrome browser from any **Model Context Protocol (MCP)** client — including Claude Code, Antigravity, Cursor, and other MCP-compatible agents — using a lightweight Manifest V3 Chrome extension and an authenticated WebSocket bridge.

Originally built for Antigravity, it works with any MCP client that supports Streamable HTTP.

By default, new tabs open in the **background** inside a **Chrome Bridge** tab group so agents can inspect pages, click, type, and take screenshots without interrupting your active tab.

## Architecture

```mermaid
flowchart LR
    Agent["MCP Client (Claude Code / Antigravity / Cursor)"]
    MCP["MCP HTTP Server (127.0.0.1:9334/mcp)"]
    WS["Authenticated WebSocket Server (127.0.0.1:9333/ws)"]
    Ext["Chrome MV3 Extension (background service worker)"]
    Tabs["Chrome Tabs (DOM + CDP Debugger)"]

    Agent -->|"Streamable HTTP"| MCP
    MCP --> WS
    WS <-->|"Token-auth WebSocket"| Ext
    Ext -->|"scripting / debugger API"| Tabs
```

## Quick Start

### Requirements

- Node.js **20+**
- Google Chrome (or any Chromium browser supporting Manifest V3 extensions)

### 1. Generate an Auth Token

The server refuses to start without an auth token of at least **32 characters**. Create one using either a token file or an environment variable:

```bash
mkdir -p ~/.config/chrome-bridge
openssl rand -hex 32 > ~/.config/chrome-bridge/token
chmod 600 ~/.config/chrome-bridge/token
```

(Alternatively, export `CHROME_BRIDGE_TOKEN` before starting the server.)

### 2. Install & Start the MCP Bridge Server

```bash
cd server
npm install
npm start
```

Verify the server is running:

```bash
curl -s http://127.0.0.1:9334/health
```

### 3. Load the Chrome Extension

1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder from this repository.
4. Click the **Chrome Bridge** extension icon in your toolbar.
5. Configure:
   - **Bridge WebSocket URL**: `ws://127.0.0.1:9333/ws` (or `ws://<your-host>:9333/ws` for remote machines)
   - **Auth Token**: the token you generated in step 1
6. Click **Save & Reconnect**. The extension badge turns green (`ON`).

### 4. Connect Your MCP Client

Point your MCP client at the Streamable HTTP endpoint:

```
http://127.0.0.1:9334/mcp
```

Example configuration (adapt to your client's config format):

```json
{
  "mcpServers": {
    "chrome-bridge": {
      "url": "http://127.0.0.1:9334/mcp"
    }
  }
}
```

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `CHROME_BRIDGE_TOKEN` | *(none)* | Shared secret (minimum 32 chars). Takes precedence over the token file. |
| `CHROME_BRIDGE_TOKEN_FILE` | `~/.config/chrome-bridge/token` | Path to a file containing the shared secret (minimum 32 chars). |
| `WS_HOST` | `127.0.0.1` | Interface for the extension WebSocket server. |
| `WS_PORT` | `9333` | Port for the extension WebSocket server. |
| `MCP_HOST` | `127.0.0.1` | Interface for the Streamable HTTP MCP server. **Warning:** `/mcp` is unauthenticated; do not bind to a non-loopback interface unless behind a trusted private network or authenticating proxy. When non-loopback, `/health` returns minimal `{ ok: true, connected }` output. |
| `MCP_PORT` | `9334` | Port for the Streamable HTTP MCP server. |
| `REQUEST_TIMEOUT_MS` | `30000` | Default timeout (ms) waiting for extension responses. |

## Optional: Remote Browser Over Tailscale / LAN

Both servers bind to `127.0.0.1` by default. If your Chrome browser runs on a different machine than your MCP server:

- **Recommended:** Forward port `9333` over SSH (`ssh -L 9333:127.0.0.1:9333 <server-host>`) and keep `ws://127.0.0.1:9333/ws` in the extension, **or** put the WebSocket behind TLS (`wss://`).
- **Private mesh (Tailscale / WireGuard):** Bind `WS_HOST` to your private interface IP (or `0.0.0.0` only on a firewalled private host) and set the extension URL to `ws://<your-host>:9333/ws`.

> **Note:** The browser `WebSocket` API does not support custom `Authorization` headers, so the extension passes the token as a `?token=` query parameter (the server also accepts `Authorization: Bearer <token>` for non-browser clients). Never expose plain `ws://` to the public internet.

## Optional: systemd User Service (Linux)

```ini
# ~/.config/systemd/user/chrome-bridge.service
[Unit]
Description=Chrome Bridge MCP Server
After=network.target

[Service]
Type=simple
WorkingDirectory=%h/chrome-bridge/server
ExecStart=/usr/bin/env node src/index.mjs
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now chrome-bridge.service
```

## Available MCP Tools (18)

| Tool | Purpose |
| :--- | :--- |
| `chrome_status` | Connection state, pause flag, domain filter mode, and active agent tab. |
| `chrome_list_tabs` | List open tabs across all windows with optional title/URL filter. |
| `chrome_open_tab` | Open a tab (background by default inside the **Chrome Bridge** group). |
| `chrome_close_tab` | Close a tab by `tabId`. |
| `chrome_focus_tab` | Bring a tab and its window to the foreground. |
| `chrome_navigate` | Navigate a tab (or open a background agent tab if none exists). |
| `chrome_go_back` | Go back in a tab's history. |
| `chrome_reload` | Reload a tab (optional cache bypass). |
| `chrome_snapshot` | Return page title, URL, visible text, and numbered refs (`@e1`, `@e2`, ...). |
| `chrome_click` | Click by ref, CSS selector, or `(x, y)` (optional CDP `trusted: true`). |
| `chrome_type` | Fill inputs, textareas, or contenteditable fields (optional CDP `trusted: true`). |
| `chrome_select` | Choose an option in a `<select>` element by value or label. |
| `chrome_press_key` | Send keyboard keys with optional modifiers. |
| `chrome_scroll` | Scroll by direction/pixels or bring an element into view. |
| `chrome_wait` | Wait for a CSS selector, text substring, or fixed delay. |
| `chrome_screenshot` | Capture viewport or full-page screenshot (works in background tabs via CDP). |
| `chrome_eval` | Run async JavaScript in a tab (disabled by default; opt-in in popup). |
| `chrome_detach_debugger` | Detach `chrome.debugger` from one or all tabs. |

## Security Controls & Safety Notice

- **Fail-closed token auth:** Server refuses to start without a 32+ character token, compares tokens using `crypto.timingSafeEqual`, and never logs token values.
- **Loopback defaults:** Both WebSocket (`9333`) and MCP HTTP (`9334`) servers bind to `127.0.0.1` by default.
- **Origin & DNS rebinding checks:** WebSocket upgrades reject non-`chrome-extension://` origins; the MCP server enforces `allowedHosts` DNS rebinding protection.
- **Safe extension defaults:** `chrome_eval` is **off** by default. Toggle **Allow AI Control**, enable/disable JS evaluation, or press **Emergency Pause & Detach All** anytime in the popup.
- **Domain Allowlist / Blocklist:** Restrict automation to specific domains (supports exact matches and `*.example.com` wildcards). Restricted browser schemes (`chrome:`, `chrome-extension:`, `devtools:`, etc.) are always blocked.
- **Visual feedback & masking:** Every interaction flashes a cyan highlight and status pill; `input[type="password"]` values are masked as `***` in snapshots.

**Safety warning:** This extension grants broad browser control (`<all_urls>`, `debugger`, `tabs`). Only connect it to an MCP server and agent you trust, consider using **Allowlist** mode or a separate Chrome profile for sensitive work, and never run `ws://` over an untrusted network.

## License

[MIT](./LICENSE) © 2026 husammoti
