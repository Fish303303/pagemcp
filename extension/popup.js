/* PageMCP popup: inject the runtime into the active tab and show its tools. */
'use strict';

let activeTab = null;

function setStatus(text, ok) {
  const el = document.getElementById('status');
  el.textContent = text;
  el.style.color = ok === false ? '#f85149' : ok === true ? '#3fb950' : '#8b949e';
}

function renderTools(tools) {
  const wrap = document.getElementById('tools');
  const list = document.getElementById('tool-list');
  if (!tools || !tools.length) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = 'block';
  list.innerHTML = tools.map((t) => '<div class="tool">' + t.name + '</div>').join('');
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function readTools(tabId) {
  for (const world of ['MAIN', 'ISOLATED']) {
    try {
      const [out] = await chrome.scripting.executeScript({
        target: { tabId },
        world,
        func: () => (window.PageMCP ? { id: window.PageMCP.pageId(), tools: window.PageMCP.tools() } : null),
      });
      if (out && out.result) return out.result;
    } catch (err) {
      /* try the next world */
    }
  }
  return null;
}

async function connect() {
  if (!activeTab) return;
  // If the page already loaded the runtime itself, do not add a second badge.
  try {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      world: 'MAIN',
      func: () => !!window.__PAGEMCP_LOADED__,
    });
    if (probe && probe.result) {
      const state = await readTools(activeTab.id);
      if (state && state.tools) renderTools(state.tools);
      setStatus('Already connected on this page.', true);
      return;
    }
  } catch (err) {
    /* probe is best-effort */
  }

  setStatus('Injecting runtime...', null);
  try {
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['pagemcp.js'],
    });
  } catch (err) {
    setStatus('This page cannot be injected: ' + err.message, false);
    return;
  }
  await new Promise((r) => setTimeout(r, 1200));
  const state = await readTools(activeTab.id);
  if (state && state.tools) {
    renderTools(state.tools);
    setStatus('Connected. ' + state.tools.length + ' tools exposed to the agent.', true);
  } else {
    setStatus('Injected. Look for the PageMCP badge at the bottom right.', true);
  }
}

async function refresh() {
  if (!activeTab) return;
  const state = await readTools(activeTab.id);
  if (state && state.tools) {
    renderTools(state.tools);
    setStatus('Connected. ' + state.tools.length + ' tools exposed.', true);
  } else {
    setStatus('Not connected on this tab yet.', null);
  }
}

(async function init() {
  activeTab = await getActiveTab();
  if (!activeTab) {
    setStatus('No active tab.', false);
    return;
  }
  document.getElementById('title').textContent = activeTab.title || '(untitled)';
  document.getElementById('url').textContent = (activeTab.url || '').replace(/^https?:\/\//, '');
  document.getElementById('connect').addEventListener('click', connect);
  document.getElementById('refresh').addEventListener('click', refresh);
  await refresh();
})();
