# Demo runbook

## 0. Prerequisites

- Node.js 18+
- Python 3.10+ (stdlib only)
- A Chromium browser (Edge or Chrome)

All commands below assume the repository root:

```
C:\Users\1\Desktop\PageMCP
```

## 1. Start the bridge

```powershell
node server/bridge.js
```

Expected stderr:

```
[pagemcp] MCP TCP on 127.0.0.1:8766
[pagemcp] HTTP runtime channel on 127.0.0.1:8765
[pagemcp] ready
```

Health check:

```powershell
Invoke-RestMethod http://127.0.0.1:8765/health
```

## 2. Serve the pages

In a second terminal:

```powershell
python -m http.server 8770 --bind 127.0.0.1 --directory .
```

## 3. Open a demo

- Coffee: <http://127.0.0.1:8770/demo/coffee/>
- Dynamic shop: <http://127.0.0.1:8770/demo/dynamic-shop/>
- Wedding: <http://127.0.0.1:8770/demo/wedding/>

Append `?auto=1` to skip the permission modal (automated tests only). Without it, every non-read action asks first.

The PageMCP badge appears at the bottom right, e.g. `PageMCP · 3 tools`.

## 4. Talk to it over MCP

```powershell
python client/mcp_client.py list
python client/mcp_client.py demo coffee
python client/mcp_client.py demo shop
python client/mcp_client.py demo wedding
```

Expected (abridged):

```
tools (3):
  - page_info
  - verify_receipt
  - submit_reserve
...
{
  "ok": true,
  "result": {"submitted": true, "confirmation": "林小姐，..."},
  "receipt": {"tool": "submit_reserve", "sig": "...", "prev": "..."}
}
verify: {"valid": true, "tool": "submit_reserve"}
```

## 5. Manual permission gate

1. Open the coffee page **without** `?auto=1`.
2. Run:

```powershell
python client/mcp_client.py call submit_reserve tools/args-coffee.json
```

3. The page shows the permission modal with the exact arguments.
4. Click **Allow once**. The client returns the confirmation and a verified receipt.
5. Click **Cancel** instead: the client gets `cancelled by user` and no receipt is issued.

## 6. Extension

1. `edge://extensions` → Developer mode.
2. **Load unpacked** → `extension/`.
3. Open any page, click the PageMCP icon, click **Connect this tab**.
4. Badge appears; tools list in the popup.

If you edit `runtime/pagemcp.js`, run `tools/sync-extension.ps1` and reload the extension.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Badge says offline | Bridge not running, or port 8765 taken |
| `unknown page` in `/poll` | Page was registered before a bridge restart; reload the tab |
| Tool named `submit_pagemcp_form_1` | The page form has no `id`; add one for a stable tool name |
| No tools for a late-rendered form | Wait ~1 s; the MutationObserver re-registers |
| Port 8770 busy | Use another port and update the URL; the runtime only cares about 8765 |

## What “done” looks like

- Three pages, three different structures, all return tools.
- A real MCP client (not a mock) calls a form tool.
- The modal shows the exact arguments.
- The receipt verifies.
- No page data leaves `127.0.0.1`.
