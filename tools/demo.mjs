#!/usr/bin/env node
/**
 * One command demo: start the bridge, serve the demo pages, open the coffee shop.
 *
 *   node tools/demo.mjs
 *
 * Then talk to it from another terminal:
 *   node tools/mcp-demo.mjs        (or: python client/mcp_client.py demo coffee)
 *
 * Ctrl+C stops both the bridge and the static server.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const HTTP_PORT = Number(process.env.PAGEMCP_HTTP_PORT || 8765);
const TCP_PORT = Number(process.env.PAGEMCP_TCP_PORT || 8766);
const DEMO_PORT = Number(process.env.PAGEMCP_DEMO_PORT || 8770);
const PAGE = `http://127.0.0.1:${DEMO_PORT}/demo/coffee/`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
};

function log(msg) {
  console.log('[demo] ' + msg);
}

// --- bridge ---------------------------------------------------------------
const bridge = spawn(process.execPath, [join(ROOT, 'server', 'bridge.js')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
});
bridge.on('exit', (code) => {
  if (code !== 0 && code !== null) log('bridge exited with code ' + code);
  shutdown(code ?? 0);
});

// --- static server for demo pages ----------------------------------------
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(join(ROOT, rel));
    if (!file.startsWith(ROOT)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log(`port ${DEMO_PORT} is busy, set PAGEMCP_DEMO_PORT to another one`);
  } else {
    log('static server error: ' + err.message);
  }
  shutdown(1);
});

server.listen(DEMO_PORT, '127.0.0.1', () => {
  log(`page served on http://127.0.0.1:${DEMO_PORT}/demo/coffee/`);
  log(`bridge http ${HTTP_PORT}, mcp tcp ${TCP_PORT}`);
  waitForBridge()
    .then(() => {
      open(PAGE);
      log('opening the coffee shop page in your browser');
      log('');
      log('now run, in a second terminal:');
      log('  node tools/mcp-demo.mjs');
      log('');
      log('Ctrl+C stops everything.');
    })
    .catch(() => log('bridge did not answer on /health, open ' + PAGE + ' anyway'));
});

// --- helpers -------------------------------------------------------------
function waitForBridge(timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolvePromise, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${HTTP_PORT}/health`);
        if (r.ok) return resolvePromise(true);
      } catch {
        /* not up yet */
      }
      if (Date.now() - started > timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 300);
    };
    tick();
  });
}

function open(url) {
  const cmd =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    log('could not open a browser, open this url yourself: ' + url);
  }
}

let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  try {
    bridge.kill();
  } catch {}
  try {
    server.close();
  } catch {}
  setTimeout(() => process.exit(code), 150);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// a friendly sanity check: the demo folder must exist
if (!existsSync(join(ROOT, 'demo', 'coffee', 'index.html'))) {
  log('demo/coffee/index.html is missing, run this from the repository root');
  shutdown(1);
}
