#!/usr/bin/env node
/**
 * PageMCP bridge.
 *
 * - HTTP on 127.0.0.1:8765 for the browser runtime (register / poll / result).
 * - MCP JSON-RPC on stdio and on 127.0.0.1:8766 (line-delimited).
 * - Every successful tool call gets an Ed25519-signed receipt.
 */
'use strict';

const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const HTTP_PORT = Number(process.env.PAGEMCP_HTTP_PORT || 8765);
const TCP_PORT = Number(process.env.PAGEMCP_TCP_PORT || 8766);

fs.mkdirSync(DATA_DIR, { recursive: true });

function log(...args) {
  process.stderr.write('[pagemcp] ' + args.join(' ') + '\n');
}

/* ------------------------------------------------------------------ */
/* keys + receipts                                                     */
/* ------------------------------------------------------------------ */

const PRIVATE_KEY_PATH = path.join(DATA_DIR, 'ed25519-private.pem');
const PUBLIC_KEY_PATH = path.join(DATA_DIR, 'ed25519-public.pem');

function loadKeys() {
  if (fs.existsSync(PRIVATE_KEY_PATH) && fs.existsSync(PUBLIC_KEY_PATH)) {
    return {
      privateKey: crypto.createPrivateKey(fs.readFileSync(PRIVATE_KEY_PATH)),
      publicKey: crypto.createPublicKey(fs.readFileSync(PUBLIC_KEY_PATH)),
    };
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(PRIVATE_KEY_PATH, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(PUBLIC_KEY_PATH, publicKey.export({ type: 'spki', format: 'pem' }));
  return { privateKey, publicKey };
}

const KEYS = loadKeys();
const PUBLIC_KEY_B64 = KEYS.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

let lastReceiptHash = null;
const receipts = [];

function makeReceipt(tool, args, result, page) {
  const base = {
    v: 1,
    ts: new Date().toISOString(),
    page: { url: page.manifest.url || '', title: page.manifest.title || '' },
    tool,
    args_sha256: sha256(stableStringify(args || {})),
    result_sha256: sha256(stableStringify(result || {})),
    prev: lastReceiptHash,
  };
  const sig = crypto.sign(null, Buffer.from(stableStringify(base)), KEYS.privateKey).toString('base64');
  const receipt = Object.assign({}, base, { sig, pub: PUBLIC_KEY_B64 });
  lastReceiptHash = sha256(stableStringify(base) + sig);
  receipts.push(receipt);
  if (receipts.length > 500) receipts.shift();
  try {
    fs.appendFileSync(path.join(DATA_DIR, 'receipts.jsonl'), JSON.stringify(receipt) + '\n');
  } catch (err) {
    log('receipt append failed:', err.message);
  }
  return receipt;
}

function verifyReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || !receipt.sig) {
    return { valid: false, reason: 'missing signature' };
  }
  const base = {
    v: receipt.v,
    ts: receipt.ts,
    page: receipt.page,
    tool: receipt.tool,
    args_sha256: receipt.args_sha256,
    result_sha256: receipt.result_sha256,
    prev: receipt.prev,
  };
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(receipt.pub || PUBLIC_KEY_B64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const valid = crypto.verify(null, Buffer.from(stableStringify(base)), key, Buffer.from(receipt.sig, 'base64'));
    return { valid, tool: receipt.tool, ts: receipt.ts };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

/* ------------------------------------------------------------------ */
/* pages + commands                                                    */
/* ------------------------------------------------------------------ */

const pages = new Map(); // pageId -> { id, manifest, queue, lastSeen }
const pending = new Map(); // commandId -> { resolve, reject, timer, pageId }
let activePageId = null;

function now() {
  return Date.now();
}

function registerPage(body) {
  let id = body.pageId;
  if (!id || !pages.has(id)) id = crypto.randomUUID();
  const existing = pages.get(id);
  pages.set(id, {
    id,
    manifest: body.manifest || {},
    queue: existing ? existing.queue : [],
    lastSeen: now(),
  });
  activePageId = id;
  log('page registered', id, 'tools for', (body.manifest && body.manifest.title) || '(untitled)');
  return id;
}

function currentPage() {
  if (activePageId && pages.has(activePageId)) return pages.get(activePageId);
  let latest = null;
  for (const page of pages.values()) {
    if (!latest || page.lastSeen > latest.lastSeen) latest = page;
  }
  return latest;
}

function sendCommand(page, command) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('browser did not answer within 60s'));
    }, 60000);
    pending.set(id, { resolve, reject, timer, pageId: page.id });
    page.queue.push(Object.assign({ id }, command));
  });
}

function resolveCommand(body) {
  const entry = pending.get(body.commandId);
  if (!entry) return false;
  pending.delete(body.commandId);
  clearTimeout(entry.timer);
  if (body.ok) entry.resolve(body.result);
  else entry.reject(new Error(body.error || 'browser action failed'));
  return true;
}

/* ------------------------------------------------------------------ */
/* tool generation                                                     */
/* ------------------------------------------------------------------ */

function slug(value) {
  return String(value || 'item')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'item';
}

function jsonType(field) {
  const t = String(field.type || 'text').toLowerCase();
  if (t === 'number' || t === 'tel') return 'string';
  return 'string';
}

function pageInfoTool() {
  return {
    name: 'page_info',
    description: 'Read what this page is: name, address, hours, menu, event, and the actions it exposes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  };
}

function waitTool() {
  return {
    name: 'wait_for_page',
    description: 'Wait until a browser tab with the PageMCP runtime registers itself.',
    inputSchema: {
      type: 'object',
      properties: { seconds: { type: 'number', description: 'How long to wait, up to 30.' } },
      additionalProperties: false,
    },
  };
}

function formTool(form) {
  const fields = Array.isArray(form.fields) ? form.fields : [];
  const properties = {};
  const required = [];
  for (const field of fields) {
    if (!field || !field.name) continue;
    properties[field.name] = {
      type: jsonType(field),
      description: field.label || field.name,
    };
    if (field.options && Array.isArray(field.options)) {
      properties[field.name].enum = field.options;
    }
    if (field.required) required.push(field.name);
  }
  const title = form.title || form.id || 'form';
  return {
    name: 'submit_' + slug(form.id || title),
    description: 'Submit the "' + title + '" form on the page. Fields: ' +
      (fields.map((f) => (f.name || '') + (f.required ? '*' : '')).filter(Boolean).join(', ') || '(none)') + '.',
    inputSchema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
  };
}

function actionTool(action) {
  const label = action.label || action.id || 'action';
  return {
    name: 'click_' + slug(action.id || label),
    description: 'Click "' + label + '" on the page.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  };
}

function calendarTool(page) {
  return {
    name: 'add_to_calendar',
    description: 'Download an .ics calendar file for the event on this page.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  };
}

function verifyTool() {
  return {
    name: 'verify_receipt',
    description: 'Verify the Ed25519 signature on a PageMCP receipt.',
    inputSchema: {
      type: 'object',
      properties: { receipt: { type: 'object', description: 'The receipt object returned by a previous tool call.' } },
      required: ['receipt'],
      additionalProperties: false,
    },
  };
}

function buildTools() {
  const page = currentPage();
  if (!page) return [waitTool()];
  const manifest = page.manifest || {};
  const tools = [pageInfoTool(), verifyTool()];
  for (const form of manifest.forms || []) tools.push(formTool(form));
  for (const action of manifest.actions || []) tools.push(actionTool(action));
  if (manifest.info && manifest.info.event) tools.push(calendarTool());
  return tools;
}

/* ------------------------------------------------------------------ */
/* tool calls                                                          */
/* ------------------------------------------------------------------ */

function textResult(payload, isError) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
    isError: !!isError,
  };
}

async function callTool(name, args) {
  if (name === 'wait_for_page') {
    const seconds = Math.min(30, Math.max(1, Number(args.seconds || 15)));
    const deadline = now() + seconds * 1000;
    while (now() < deadline) {
      const page = currentPage();
      if (page) return textResult({ ok: true, page: page.manifest.title || page.manifest.url, tools: buildTools().map((t) => t.name) });
      await new Promise((r) => setTimeout(r, 300));
    }
    return textResult({ ok: false, error: 'no page registered' }, true);
  }

  if (name === 'verify_receipt') {
    return textResult(verifyReceipt(args.receipt));
  }

  const page = currentPage();
  if (!page) return textResult({ ok: false, error: 'no page registered; call wait_for_page first' }, true);
  const manifest = page.manifest || {};

  try {
    if (name === 'page_info') {
      const result = await sendCommand(page, { type: 'page_info' });
      const receipt = makeReceipt(name, args || {}, result, page);
      return textResult({ ok: true, result, receipt });
    }

    if (name === 'add_to_calendar') {
      const result = await sendCommand(page, { type: 'add_to_calendar' });
      const receipt = makeReceipt(name, args || {}, result, page);
      return textResult({ ok: true, result, receipt });
    }

    if (name.startsWith('submit_')) {
      const form = (manifest.forms || []).find((f) => 'submit_' + slug(f.id || f.title) === name);
      if (!form) return textResult({ ok: false, error: 'form not found: ' + name }, true);
      const result = await sendCommand(page, { type: 'submit_form', formId: form.id, values: args || {} });
      const receipt = makeReceipt(name, args || {}, result, page);
      return textResult({ ok: true, result, receipt });
    }

    if (name.startsWith('click_')) {
      const action = (manifest.actions || []).find((a) => 'click_' + slug(a.id || a.label) === name);
      if (!action) return textResult({ ok: false, error: 'action not found: ' + name }, true);
      const result = await sendCommand(page, { type: 'click', actionId: action.id });
      const receipt = makeReceipt(name, args || {}, result, page);
      return textResult({ ok: true, result, receipt });
    }

    return textResult({ ok: false, error: 'unknown tool: ' + name }, true);
  } catch (err) {
    return textResult({ ok: false, error: err.message }, true);
  }
}

/* ------------------------------------------------------------------ */
/* MCP JSON-RPC                                                        */
/* ------------------------------------------------------------------ */

async function handleRpc(msg) {
  const id = msg.id;
  const method = msg.method;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'pagemcp', version: '0.1.0' },
      },
    };
  }

  if (method === 'notifications/initialized') return null;

  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: buildTools() } };
  }

  if (method === 'tools/call') {
    const params = msg.params || {};
    const result = await callTool(params.name, params.arguments || {});
    return { jsonrpc: '2.0', id, result };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: 'method not found: ' + method },
  };
}

function attachJsonRpcLineHandler(onLine) {
  return (line) => {
    const text = String(line || '').trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (err) {
      onLine(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }));
      return;
    }
    Promise.resolve(handleRpc(msg))
      .then((response) => {
        if (response) onLine(JSON.stringify(response));
      })
      .catch((err) => {
        onLine(JSON.stringify({ jsonrpc: '2.0', id: msg.id || null, error: { code: -32603, message: err.message } }));
      });
  };
}

/* stdio */
const stdioHandler = attachJsonRpcLineHandler((line) => process.stdout.write(line + '\n'));
readline.createInterface({ input: process.stdin }).on('line', stdioHandler);

/* TCP */
net.createServer((socket) => {
  socket.setEncoding('utf8');
  const rl = readline.createInterface({ input: socket });
  const send = (line) => {
    try {
      socket.write(line + '\n');
    } catch (err) {
      /* ignore */
    }
  };
  const handler = attachJsonRpcLineHandler(send);
  rl.on('line', handler);
}).listen(TCP_PORT, '127.0.0.1', () => log('MCP TCP on 127.0.0.1:' + TCP_PORT));

/* ------------------------------------------------------------------ */
/* HTTP for the runtime                                                */
/* ------------------------------------------------------------------ */

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname === '/') {
    const page = currentPage();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(
      '<!doctype html><meta charset="utf-8"><title>PageMCP</title>' +
      '<body style="font:15px system-ui;background:#0e1116;color:#e6edf3;padding:36px;line-height:1.7">' +
      '<h2 style="margin:0 0 8px">PageMCP</h2>' +
      '<p style="color:#8b949e;margin:0 0 22px">Any tab, a permissioned MCP server.</p>' +
      '<p>MCP TCP: <code>127.0.0.1:' + TCP_PORT + '</code></p>' +
      '<p>Registered pages: <b>' + pages.size + '</b></p>' +
      '<p>Active page: <b>' + (page ? (page.manifest.title || page.manifest.url || page.id) : 'none') + '</b></p>' +
      '<p>Receipts: <b>' + receipts.length + '</b></p>' +
      '</body>'
    );
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    const page = currentPage();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      ok: true,
      pages: pages.size,
      active: page ? { id: page.id, title: page.manifest.title, url: page.manifest.url } : null,
      tools: buildTools().map((t) => t.name),
      receipts: receipts.length,
    }, null, 2));
  }

  if (req.method === 'GET' && url.pathname === '/receipts') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(receipts.slice(-20), null, 2));
  }

  if (req.method === 'POST' && url.pathname === '/register') {
    try {
      const body = await readBody(req);
      const id = registerPage(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, pageId: id }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }

  if (req.method === 'GET' && url.pathname === '/poll') {
    const pageId = url.searchParams.get('pageId');
    const page = pages.get(pageId);
    if (!page) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'unknown page' }));
    }
    page.lastSeen = now();
    if (!page.queue.length) {
      res.writeHead(204);
      return res.end();
    }
    const command = page.queue.shift();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, command }));
  }

  if (req.method === 'POST' && url.pathname === '/result') {
    try {
      const body = await readBody(req);
      const found = resolveCommand(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: found }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'not found' }));
});

server.listen(HTTP_PORT, '127.0.0.1', () => {
  log('HTTP runtime channel on 127.0.0.1:' + HTTP_PORT);
});

setInterval(() => {
  const cutoff = now() - 5 * 60 * 1000;
  for (const [id, page] of pages) {
    if (page.lastSeen < cutoff && !page.queue.length) pages.delete(id);
  }
}, 60000).unref();

log('ready');
