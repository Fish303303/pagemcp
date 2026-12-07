#!/usr/bin/env node
/**
 * Minimal PageMCP client, no dependencies.
 *
 *   node tools/mcp-demo.mjs            full coffee demo (reads, books, verifies)
 *   node tools/mcp-demo.mjs list       list the tools on the current page
 *   node tools/mcp-demo.mjs info       read the page state only
 *
 * Start the bridge first: node tools/demo.mjs
 */
import { connect } from 'node:net';

const PORT = Number(process.env.PAGEMCP_TCP_PORT || 8766);
const HOST = '127.0.0.1';

function client() {
  const socket = connect({ host: HOST, port: PORT });
  socket.setEncoding('utf8');
  let buffer = '';
  const waiting = new Map();
  let nextId = 1;

  socket.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const resolve = waiting.get(msg.id);
      if (resolve) {
        waiting.delete(msg.id);
        resolve(msg);
      }
    }
  });

  const send = (method, params, notification = false) =>
    new Promise((resolve, reject) => {
      const msg = { jsonrpc: '2.0', method };
      if (params !== undefined) msg.params = params;
      if (!notification) msg.id = nextId++;
      const payload = JSON.stringify(msg) + '\n';
      if (notification) {
        socket.write(payload);
        return resolve(null);
      }
      const timer = setTimeout(() => {
        waiting.delete(msg.id);
        reject(new Error('timeout waiting for ' + method));
      }, 90000);
      waiting.set(msg.id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      socket.write(payload);
    });

  const call = async (name, args = {}) => {
    const resp = await send('tools/call', { name, arguments: args });
    if (resp.error) throw new Error(resp.error.message || String(resp.error));
    return text(resp);
  };

  return { socket, send, call, close: () => socket.end() };
}

function text(resp) {
  const content = resp?.result?.content;
  if (!Array.isArray(content) || !content.length) return '';
  const first = content.find((c) => c.type === 'text');
  return first ? first.text : '';
}

const tomorrow = () => {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};

const mode = process.argv[2] || 'demo';
const m = client();

m.socket.on('error', (err) => {
  console.error('cannot reach the bridge on ' + HOST + ':' + PORT + ' — start it with: node tools/demo.mjs');
  console.error(err.message);
  process.exit(1);
});

(async () => {
  await m.send('initialize', {});
  await m.send('notifications/initialized', {}, true);

  if (mode === 'list') {
    const tools = (await m.send('tools/list', {})).result?.tools || [];
    for (const t of tools) console.log('- ' + t.name + (t.description ? '  ' + t.description : ''));
    m.close();
    return;
  }

  if (mode === 'info') {
    console.log(await m.call('page_info'));
    m.close();
    return;
  }

  await m.call('wait_for_page', { seconds: 20 });
  const tools = (await m.send('tools/list', {})).result?.tools || [];
  console.log('tools on this page: ' + tools.map((t) => t.name).join(', '));
  console.log('');
  console.log('page:');
  console.log(await m.call('page_info'));
  console.log('');

  const submit = tools.find((t) => t.name.startsWith('submit_'));
  if (!submit) {
    console.log('no submit tool on this page, nothing to book');
    m.close();
    return;
  }

  const args = {
    name: '林小姐',
    phone: '13800000000',
    date: tomorrow(),
    time: '14:00',
    guests: '2',
    seat: 'window',
    notes: '靠窗',
  };
  console.log('agent wants to call ' + submit.name + ' with:');
  console.log(JSON.stringify(args, null, 2));
  console.log('');
  console.log('this is not a read: the browser will ask the person in the page first');
  console.log('');

  const raw = await m.call(submit.name, args);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    console.log(raw);
    m.close();
    return;
  }
  console.log('booked: ' + (data.result?.confirmation || 'ok'));
  if (data.receipt) {
    console.log('receipt sig: ' + String(data.receipt.sig).slice(0, 26) + '...');
    const verified = await m.call('verify_receipt', { receipt: data.receipt });
    console.log('verify: ' + verified.replace(/\s+/g, ' ').slice(0, 120));
  }
  m.close();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
