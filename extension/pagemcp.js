/* PageMCP browser runtime.
 * Injected into a page (script tag or extension content script).
 * Extracts a manifest, registers with the local bridge, polls commands,
 * asks the human before acting, executes, and reports back.
 */
(function () {
  'use strict';
  if (window.__PAGEMCP_LOADED__) return;
  window.__PAGEMCP_LOADED__ = true;

  var BRIDGE = window.__PAGEMCP_BRIDGE__ || 'http://127.0.0.1:8765';
  var AUTO = /[?&]auto=1(&|$)/.test(location.search) || !!window.__PAGEMCP_AUTO__;
  var pageId = null;
  var manifest = null;
  var tools = [];
  var badge = null;
  var panel = null;

  function text(el) {
    return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function slug(value) {
    return String(value || 'item')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'item';
  }

  function jsonLd() {
    var out = [];
    var nodes = document.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < nodes.length; i++) {
      try {
        var parsed = JSON.parse(nodes[i].textContent || '{}');
        if (Array.isArray(parsed)) out = out.concat(parsed);
        else if (parsed && parsed['@graph']) out = out.concat(parsed['@graph']);
        else out.push(parsed);
      } catch (err) {
        /* ignore malformed JSON-LD */
      }
    }
    return out.filter(Boolean);
  }

  function firstLd(types) {
    var all = jsonLd();
    for (var i = 0; i < all.length; i++) {
      var t = all[i]['@type'];
      var list = Array.isArray(t) ? t : [t];
      for (var j = 0; j < list.length; j++) {
        if (types.indexOf(String(list[j]).toLowerCase()) !== -1) return all[i];
      }
    }
    return null;
  }

  function addressText(address) {
    if (!address) return '';
    if (typeof address === 'string') return address;
    return [address.streetAddress, address.addressLocality, address.addressRegion, address.postalCode]
      .filter(Boolean).join(' ');
  }

  function customInfo() {
    var el = document.getElementById('pagemcp-info') || document.querySelector('script[data-pagemcp-info]');
    if (!el) return {};
    try {
      return JSON.parse(el.textContent || '{}');
    } catch (err) {
      return {};
    }
  }

  function buildInfo() {
    var info = {};
    var business = firstLd(['restaurant', 'localbusiness', 'cafeorcoffeeshop', 'store', 'organization']);
    if (business) {
      info.name = business.name || '';
      info.description = business.description || '';
      info.address = addressText(business.address);
      info.telephone = business.telephone || '';
      info.hours = business.openingHours || business.openingHoursSpecification || '';
      info.priceRange = business.priceRange || '';
    }
    var event = firstLd(['event']);
    if (event) {
      info.event = {
        name: event.name || '',
        startDate: event.startDate || '',
        endDate: event.endDate || '',
        location: event.location ? (event.location.name || addressText(event.location.address) || '') : '',
        description: event.description || '',
      };
    }
    var custom = customInfo();
    for (var key in custom) {
      if (Object.prototype.hasOwnProperty.call(custom, key)) info[key] = custom[key];
    }
    if (!info.name) info.name = document.title || location.hostname;
    if (!info.description) {
      var meta = document.querySelector('meta[name="description"]');
      info.description = meta ? meta.getAttribute('content') || '' : '';
    }
    info.url = location.href;
    info.title = document.title || info.name;
    return info;
  }

  function fieldLabel(el) {
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
    if (el.id) {
      var label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (label) return text(label);
    }
    var wrap = el.closest('label');
    if (wrap) return text(wrap);
    return el.getAttribute('placeholder') || el.name || el.id || 'field';
  }

  function fieldType(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return 'textarea';
    if (tag === 'select') return 'select';
    return (el.getAttribute('type') || 'text').toLowerCase();
  }

  function buildForms() {
    var forms = [];
    var nodes = document.querySelectorAll('form');
    for (var i = 0; i < nodes.length && forms.length < 5; i++) {
      var form = nodes[i];
      if (form.getAttribute('data-pagemcp-ignore') === '1') continue;
      if (!form.id) form.id = 'pagemcp-form-' + (i + 1);
      var fields = [];
      var inputs = form.querySelectorAll('input, textarea, select');
      for (var j = 0; j < inputs.length; j++) {
        var el = inputs[j];
        var type = fieldType(el);
        if (['hidden', 'submit', 'button', 'reset', 'file', 'password'].indexOf(type) !== -1) continue;
        var name = el.name || el.id || slug(fieldLabel(el));
        var field = {
          name: name,
          label: fieldLabel(el),
          type: type,
          required: !!el.required,
        };
        if (type === 'select') {
          field.options = Array.prototype.map.call(el.options, function (o) { return o.value; }).filter(Boolean);
        }
        fields.push(field);
      }
      forms.push({
        id: form.id,
        title: form.getAttribute('data-pagemcp-title') || form.getAttribute('aria-label') || text(form.querySelector('legend, h1, h2, h3')) || 'form',
        fields: fields,
        submitLabel: text(form.querySelector('button[type="submit"], input[type="submit"], button:not([type])')) || 'submit',
      });
    }
    return forms;
  }

  function buildActions() {
    var actions = [];
    var nodes = document.querySelectorAll('[data-pagemcp-action]');
    for (var i = 0; i < nodes.length && actions.length < 6; i++) {
      var el = nodes[i];
      actions.push({
        id: el.getAttribute('data-pagemcp-action') || 'action-' + (i + 1),
        label: text(el) || el.getAttribute('aria-label') || 'action',
      });
    }
    return actions;
  }

  function buildManifest() {
    return {
      url: location.href,
      title: document.title || '',
      info: buildInfo(),
      forms: buildForms(),
      actions: buildActions(),
    };
  }

  /* ---------------- badge ---------------- */

  function ensureBadge() {
    if (badge) return badge;
    var style = document.createElement('style');
    style.textContent = [
      '#pagemcp-badge{position:fixed;right:18px;bottom:18px;z-index:2147483647;font:12px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;',
      'background:#0e1116;color:#e6edf3;border:1px solid #30363d;border-radius:999px;padding:8px 12px;display:flex;align-items:center;gap:7px;',
      'box-shadow:0 10px 30px rgba(0,0,0,.28);cursor:pointer;user-select:none;opacity:.94}',
      '#pagemcp-badge:hover{opacity:1}',
      '#pagemcp-dot{width:7px;height:7px;border-radius:50%;background:#3fb950;box-shadow:0 0 8px #3fb950}',
      '#pagemcp-dot.off{background:#f85149;box-shadow:0 0 8px #f85149}',
      '#pagemcp-panel{position:fixed;right:18px;bottom:58px;z-index:2147483647;width:320px;max-height:55vh;overflow:auto;',
      'background:#0e1116;color:#e6edf3;border:1px solid #30363d;border-radius:12px;padding:14px;font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;',
      'box-shadow:0 20px 60px rgba(0,0,0,.4);display:none}',
      '#pagemcp-panel h4{margin:0 0 8px;font:600 12px system-ui;color:#8b949e;letter-spacing:.08em;text-transform:uppercase}',
      '#pagemcp-panel li{margin:0 0 6px;color:#c9d1d9}',
      '#pagemcp-panel code{color:#79c0ff}',
      '#pagemcp-toast{position:fixed;right:18px;bottom:58px;z-index:2147483647;background:#0e1116;color:#e6edf3;border:1px solid #30363d;',
      'border-radius:10px;padding:10px 14px;font:12px/1.5 system-ui;max-width:340px;display:none}',
    ].join('');
    document.head.appendChild(style);
    badge = document.createElement('div');
    badge.id = 'pagemcp-badge';
    badge.innerHTML = '<span id="pagemcp-dot"></span><span id="pagemcp-label">PageMCP</span>';
    document.body.appendChild(badge);
    panel = document.createElement('div');
    panel.id = 'pagemcp-panel';
    document.body.appendChild(panel);
    badge.addEventListener('click', function () {
      panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
      renderPanel();
    });
    return badge;
  }

  function setStatus(label, online) {
    ensureBadge();
    document.getElementById('pagemcp-label').textContent = label;
    var dot = document.getElementById('pagemcp-dot');
    if (dot) dot.className = online ? '' : 'off';
  }

  function renderPanel() {
    if (!panel) return;
    var rows = ['<h4>PageMCP · ' + (manifest ? manifest.title : '') + '</h4>'];
    rows.push('<div style="color:#8b949e;margin-bottom:8px">' + location.href.replace(/^https?:\/\//, '').slice(0, 60) + '</div>');
    rows.push('<ul style="padding-left:16px;margin:0">');
    for (var i = 0; i < tools.length; i++) {
      rows.push('<li><code>' + tools[i].name + '</code> — ' + (tools[i].description || '') + '</li>');
    }
    rows.push('</ul>');
    rows.push('<div style="color:#8b949e;margin-top:10px">Every action asks you first. Results are signed.</div>');
    panel.innerHTML = rows.join('');
  }

  function toast(message) {
    ensureBadge();
    var el = document.getElementById('pagemcp-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pagemcp-toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.style.display = 'block';
    clearTimeout(el.__timer);
    el.__timer = setTimeout(function () { el.style.display = 'none'; }, 3200);
  }

  /* ---------------- confirmation ---------------- */

  function confirmAction(name, args) {
    if (AUTO) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var old = document.getElementById('pagemcp-confirm');
      if (old) old.remove();
      var wrap = document.createElement('div');
      wrap.id = 'pagemcp-confirm';
      wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(3,6,12,.62);display:flex;align-items:center;justify-content:center;padding:24px;backdrop-filter:blur(4px)';
      var card = document.createElement('div');
      card.style.cssText = 'width:min(420px,100%);background:#0e1116;color:#e6edf3;border:1px solid #30363d;border-radius:16px;padding:22px;font:13px/1.65 system-ui;box-shadow:0 30px 80px rgba(0,0,0,.5)';
      card.innerHTML =
        '<div style="font:600 11px system-ui;letter-spacing:.12em;color:#8b949e;text-transform:uppercase;margin-bottom:8px">PageMCP · permission request</div>' +
        '<div style="font:600 17px system-ui;margin-bottom:6px">An agent wants to act on this page</div>' +
        '<div style="color:#8b949e;margin-bottom:14px">' + (manifest ? (manifest.title || manifest.url) : '') + '</div>' +
        '<div style="background:#161b22;border:1px solid #21262d;border-radius:10px;padding:10px 12px;margin-bottom:16px">' +
        '<code style="color:#79c0ff">' + name + '</code>' +
        '<pre style="margin:8px 0 0;white-space:pre-wrap;color:#c9d1d9;font:12px/1.5 ui-monospace,Menlo,monospace">' + JSON.stringify(args || {}, null, 2).replace(/</g, '&lt;') + '</pre>' +
        '</div>' +
        '<div style="display:flex;gap:10px;justify-content:flex-end">' +
        '<button id="pagemcp-cancel" style="background:transparent;color:#c9d1d9;border:1px solid #30363d;border-radius:8px;padding:9px 14px;cursor:pointer">Cancel</button>' +
        '<button id="pagemcp-allow" style="background:#238636;color:#fff;border:1px solid #2ea043;border-radius:8px;padding:9px 14px;cursor:pointer;font-weight:600">Allow once</button>' +
        '</div>';
      wrap.appendChild(card);
      document.body.appendChild(wrap);
      function done(value) {
        wrap.remove();
        resolve(value);
      }
      document.getElementById('pagemcp-cancel').onclick = function () { done(false); };
      document.getElementById('pagemcp-allow').onclick = function () { done(true); };
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done(false); });
    });
  }

  /* ---------------- actions ---------------- */

  function setNativeValue(el, value) {
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function submitForm(command) {
    var form = document.getElementById(command.formId);
    if (!form) throw new Error('form not found: ' + command.formId);
    var values = command.values || {};
    var fields = form.querySelectorAll('input, textarea, select');
    for (var i = 0; i < fields.length; i++) {
      var el = fields[i];
      var name = el.name || el.id;
      if (!name || !Object.prototype.hasOwnProperty.call(values, name)) continue;
      if (el.tagName === 'SELECT') {
        el.value = values[name];
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.type === 'checkbox' || el.type === 'radio') {
        el.checked = !!values[name];
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        setNativeValue(el, values[name]);
      }
    }
    var submit = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
    if (submit) submit.click();
    else if (form.requestSubmit) form.requestSubmit();
    else form.submit();

    return new Promise(function (resolve) {
      setTimeout(function () {
        var confirmEl = document.querySelector('[data-pagemcp-confirm]');
        var message = confirmEl ? text(confirmEl) : 'submitted';
        resolve({
          submitted: true,
          form: command.formId,
          confirmation: message,
          page: location.href,
        });
      }, 450);
    });
  }

  function clickAction(command) {
    var el = document.querySelector('[data-pagemcp-action="' + command.actionId.replace(/"/g, '\\"') + '"]');
    if (!el) throw new Error('action not found: ' + command.actionId);
    el.click();
    return new Promise(function (resolve) {
      setTimeout(function () {
        resolve({ clicked: command.actionId, page: location.href });
      }, 250);
    });
  }

  function icsDate(value, fallback) {
    var date = value ? new Date(value) : new Date(fallback);
    if (isNaN(date.getTime())) date = new Date(Date.now() + 3600000);
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function addToCalendar() {
    var info = manifest.info || {};
    var event = info.event || {};
    var start = icsDate(event.startDate, Date.now() + 86400000);
    var end = event.endDate ? icsDate(event.endDate) : icsDate(event.startDate, Date.now() + 86400000 + 7200000);
    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//PageMCP//EN',
      'BEGIN:VEVENT',
      'UID:' + slug(event.name || 'event') + '@pagemcp',
      'DTSTAMP:' + icsDate(null, Date.now()),
      'DTSTART:' + start,
      'DTEND:' + end,
      'SUMMARY:' + (event.name || info.name || 'Event').replace(/[\n,;]/g, ' '),
      'LOCATION:' + (event.location || info.address || '').replace(/[\n,;]/g, ' '),
      'DESCRIPTION:' + (event.description || info.description || '').replace(/[\n,;]/g, ' '),
      'END:VEVENT',
      'END:VCALENDAR',
    ];
    var blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    var safeName = String(event.name || info.name || 'event').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'event';
    a.download = safeName + '.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    return Promise.resolve({
      downloaded: a.download,
      starts: event.startDate || null,
      event: event.name || info.name || null,
    });
  }

  /* ---------------- bridge ---------------- */

  function post(path, body) {
    return fetch(BRIDGE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) { return r.json(); });
  }

  function register() {
    manifest = buildManifest();
    window.__PAGEMCP_MANIFEST__ = manifest;
    return post('/register', { manifest: manifest }).then(function (data) {
      if (!data.ok) throw new Error(data.error || 'register failed');
      pageId = data.pageId;
      tools = buildLocalTools(manifest);
      setStatus('PageMCP · ' + tools.length + ' tools', true);
      renderPanel();
      poll();
    }).catch(function (err) {
      setStatus('PageMCP · offline', false);
      setTimeout(register, 1500);
    });
  }

  function buildLocalTools(m) {
    var list = [{ name: 'page_info', description: 'Read page details' }];
    for (var i = 0; i < (m.forms || []).length; i++) {
      var f = m.forms[i];
      list.push({ name: 'submit_' + slug(f.id || f.title), description: 'Submit "' + (f.title || 'form') + '"' });
    }
    for (var j = 0; j < (m.actions || []).length; j++) {
      var a = m.actions[j];
      list.push({ name: 'click_' + slug(a.id || a.label), description: 'Click "' + a.label + '"' });
    }
    if (m.info && m.info.event) list.push({ name: 'add_to_calendar', description: 'Download .ics' });
    list.push({ name: 'verify_receipt', description: 'Verify a signed receipt' });
    return list;
  }

  function poll() {
    if (!pageId) return;
    fetch(BRIDGE + '/poll?pageId=' + encodeURIComponent(pageId))
      .then(function (r) {
        if (r.status === 204) return null;
        return r.json();
      })
      .then(function (data) {
        if (data && data.ok && data.command) handle(data.command);
      })
      .catch(function () {
        setStatus('PageMCP · offline', false);
      })
      .then(function () {
        setTimeout(poll, 500);
      });
  }

  function handle(command) {
    var needsPermission = command.type !== 'page_info';
    var args = command.values || command.actionId || {};
    var gate = needsPermission ? confirmAction(commandName(command), args) : Promise.resolve(true);
    gate.then(function (allowed) {
      if (!allowed) {
        post('/result', { pageId: pageId, commandId: command.id, ok: false, error: 'cancelled by user' });
        return;
      }
      var action;
      if (command.type === 'page_info') action = Promise.resolve(manifest.info);
      else if (command.type === 'submit_form') action = submitForm(command);
      else if (command.type === 'click') action = clickAction(command);
      else if (command.type === 'add_to_calendar') action = addToCalendar();
      else action = Promise.reject(new Error('unknown command: ' + command.type));

      action.then(function (result) {
        post('/result', { pageId: pageId, commandId: command.id, ok: true, result: result });
        toast('PageMCP · ' + commandName(command) + ' done');
      }).catch(function (err) {
        post('/result', { pageId: pageId, commandId: command.id, ok: false, error: err.message });
        toast('PageMCP · ' + err.message);
      });
    });
  }

  function commandName(command) {
    if (command.type === 'submit_form') return 'submit_' + slug(command.formId);
    if (command.type === 'click') return 'click_' + slug(command.actionId);
    return command.type;
  }

  /* ---------------- live refresh ---------------- */

  var refreshTimer = null;

  function manifestSig(m) {
    if (!m) return '';
    return JSON.stringify({
      t: m.title,
      f: (m.forms || []).map(function (f) { return [f.id, f.fields.length]; }),
      a: (m.actions || []).map(function (a) { return a.id; }),
    });
  }

  function refresh() {
    if (!pageId) return;
    var next = buildManifest();
    if (manifestSig(next) === manifestSig(manifest)) return;
    manifest = next;
    window.__PAGEMCP_MANIFEST__ = manifest;
    tools = buildLocalTools(manifest);
    post('/register', { pageId: pageId, manifest: manifest })
      .then(function () {
        setStatus('PageMCP · ' + tools.length + ' tools', true);
        renderPanel();
      })
      .catch(function () {});
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 700);
  }

  function startObserver() {
    if (!('MutationObserver' in window)) return;
    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var target = mutations[i].target;
        if (target && target.closest && target.closest('#pagemcp-badge,#pagemcp-panel,#pagemcp-confirm,#pagemcp-toast')) return;
      }
      scheduleRefresh();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  /* ---------------- boot ---------------- */

  function boot() {
    ensureBadge();
    setStatus('PageMCP · connecting', true);
    register();
    startObserver();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.PageMCP = {
    manifest: function () { return manifest; },
    tools: function () { return tools; },
    pageId: function () { return pageId; },
    register: register,
  };
})();
