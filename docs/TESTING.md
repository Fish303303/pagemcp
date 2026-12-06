# Test log

Environment: Windows 11, Node.js v24.21.0, Python 3.14, Microsoft Edge (Chromium) headless,
localhost only. Date: 2026-12-05.

All tests were run against a live bridge and a real MCP client
(`client/mcp_client.py`) over TCP `127.0.0.1:8766`. No mocks.

## 1. Static shop (coffee)

Page: `http://127.0.0.1:8770/demo/coffee/`

- Tools: `page_info`, `verify_receipt`, `submit_reserve`
- `page_info` returned name `山止咖啡`, address, hours `Mo-Su 10:00-20:00`, phone, and the
  four menu items.
- `submit_reserve` with `{name, phone, date, time, guests, seat, notes}` returned:
  - `submitted: true`
  - `confirmation: "林小姐，2026-12-06 14:00 的 2 个位子，先给你留着。我们回电确认。"`
- Receipt: `tool: submit_reserve`, `prev` chained, `verify_receipt → valid: true`.

## 2. Late-rendered DOM (dynamic shop)

Page: `http://127.0.0.1:8770/demo/dynamic-shop/`

- Products and the booking form are injected 600 ms after load.
- The runtime registered with 3 tools **after** the MutationObserver saw the form:
  `submit_fitting`.
- `page_info` returned `NORTH SUPPLY`, address, hours, `drop: Drop 017`.
- `submit_fitting` returned `confirmation: "K，2026-12-13 的 M 码试穿时段，留好了。"`
- Receipt verified.

This is the regression that mattered: without the observer, the page registered before the
form existed and had no submit tool.

## 3. Event page (wedding)

Page: `http://127.0.0.1:8770/demo/wedding/`

- Tools: `page_info`, `verify_receipt`, `submit_rsvp_form`, `click_map`,
  `add_to_calendar`.
- `page_info` returned the event: `2027-04-18T16:00:00+08:00`, `云栖花园`.
- `submit_rsvp_form` returned `confirmation: "阿青，留了 2 个位子。四月十八，花园里见。"`
- `add_to_calendar` produced `周予安与许南枝的婚礼.ics` (Chinese filename preserved) with
  the event start.
- `click_map` returned `clicked: map`.
- Every receipt verified.

## 4. Manual permission gate — allow

Page opened **without** `?auto=1`.

- A client call to `submit_reserve` paused.
- The page showed the modal: tool `submit_reserve`, exact arguments, Cancel / Allow once.
- Clicking **Allow once** completed the form; the client received the confirmation and a
  valid receipt.

Screenshot: `docs/shots/modal.png`, `docs/shots/confirmed.png`.

## 5. Manual permission gate — cancel

- Same flow, clicked **Cancel**.
- Client received `{ "ok": false, "error": "cancelled by user" }`.
- No receipt was issued; the form was not submitted.

Screenshot: `docs/shots/cancel.png`.

## 6. Receipt tamper

`tools/tamper_test.py` (not included in this repo; the same test was run in the working
copy):

```
original tool: page_info
valid as issued: {"valid": true, ...}
after tamper:   {"valid": false, "tool": "submit_evil", ...}
```

The signature covers `{page, tool, args_sha256, result_sha256, prev}`; changing any field
breaks it.

## 7. Extension injection

- Loaded `extension/` unpacked in headless Edge (`--load-extension`).
- From the extension page, called exactly what the popup calls:
  `chrome.scripting.executeScript({target:{tabId}, files:['pagemcp.js']})` into a new
  coffee tab.
- The runtime registered and reported tools: `page_info`, `submit_reserve`,
  `verify_receipt`.
- This validates the permission and injection path. The popup button itself was not
  clicked (headless CDP opened `popup.html` in a tab, where the active tab is the popup,
  not the page).

## Not tested in this run

- The popup **button click** on a real page under a real popup (the injection path it calls
  is tested above).
- Pages with strict CSP that block `fetch` from the page context.
- Cross-tab or multi-page orchestration (explicitly out of scope for v0.1).
- Safari/Firefox extension packaging.

## Reproduce

```powershell
node server/bridge.js
python -m http.server 8770 --bind 127.0.0.1 --directory .
python client/mcp_client.py demo coffee
python client/mcp_client.py demo shop
python client/mcp_client.py demo wedding
```
