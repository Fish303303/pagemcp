# Architecture

## The bet

Agents do not need another crawler. They need a safe way to *act* on pages that will never ship an integration. The hard part is not extracting a menu; it is letting an agent fill a form without handing it the keys to the browser.

PageMCP splits the problem into three pieces:

1. **Runtime (in the page)** — knows the DOM, owns the confirmation modal, executes only declared actions.
2. **Bridge (local process)** — owns the tool registry, the command queue, and the signing key.
3. **MCP server** — exposes the page as tools to any MCP client.

## Sequence

```
agent → tools/list → bridge → build tools from manifest
agent → tools/call submit_reserve {name, date, guests}
bridge → queue command → runtime polls /poll
runtime → confirmation modal → human clicks Allow
runtime → fills form → dispatches input/change → submits
runtime → POST /result {ok, confirmation}
bridge → signs receipt → returns content + receipt
agent → verify_receipt → valid: true
```

Polling is deliberate: it survives page reloads, iframes, and browsers that throttle WebSockets in background tabs. The latency is 500 ms, which is invisible for form actions and trivial to change.

## Tool generation

The manifest is a plain JSON object:

```json
{
  "url": "https://shop.example/coffee",
  "title": "山止咖啡",
  "info": {"name": "山止咖啡", "address": "...", "hours": "...", "menu": []},
  "forms": [{
    "id": "reserve",
    "title": "订位",
    "fields": [
      {"name": "name", "label": "怎么称呼", "type": "text", "required": true},
      {"name": "guests", "label": "几位", "type": "select", "options": ["1", "2"]}
    ]
  }],
  "actions": [{"id": "map", "label": "一键导航"}]
}
```

The bridge maps it to MCP tools:

| Manifest | Tool |
| --- | --- |
| always | `page_info` |
| each form | `submit_<form id>` with a JSON Schema built from fields |
| each action | `click_<action id>` |
| `info.event` | `add_to_calendar` |
| always | `verify_receipt` |

The tool names are stable, lowercased, and ASCII-only. Human labels stay in descriptions.

## Receipts

```json
{
  "v": 1,
  "ts": "2026-12-05T14:50:34.315Z",
  "page": {"url": "...", "title": "..."},
  "tool": "submit_reserve",
  "args_sha256": "...",
  "result_sha256": "...",
  "prev": "96b86cd0...",
  "sig": "base64...",
  "pub": "base64..."
}
```

- Signed with Ed25519 over a stable (sorted-key) JSON encoding.
- `prev` chains receipts; tampering with one breaks the chain.
- `verify_receipt` accepts a receipt object and verifies the signature locally.
- Keys live in `data/` and are generated on first run.

Receipts are evidence of *what the bridge saw and signed*, not proof that the page told the truth. That distinction is documented in the README.

## Threat model

| Threat | Mitigation |
| --- | --- |
| Agent clicks “buy” on its own | Only declared tools exist; every action needs a human click |
| Prompt injection in page text | Page text is data; tools are derived from forms/actions, not instructions |
| Malicious page exfiltrates data | Runtime only talks to `127.0.0.1`; no cloud |
| Forged result | Ed25519 receipt + hash chain |
| Credential theft | Password/file inputs are skipped |
| Tool explosion | Forms capped at 5, actions at 6, names sanitized |

## What is deliberately missing

- No arbitrary JS execution tool.
- No cross-origin iframe traversal in v0.1.
- No LLM in the extraction path (rules first; LLM fallback is next).
- No multi-tab orchestration.

These are scope cuts, not oversights. A smaller surface is easier to trust, and trust is the point.
