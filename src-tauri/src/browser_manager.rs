use crate::cdp;
use crate::config;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use fleet_core::{
    AppConfig, BrowserActionResult, BrowserActivityEvent, BrowserConsoleEntry, BrowserCookie,
    BrowserEngine, BrowserImportResult, BrowserOriginStorage, BrowserProfile, BrowserRect,
    BrowserSnapshotResult, BrowserStateSummary, BrowserStorageInfo, BrowserStorageMigrationResult,
    BrowserStorageState, BrowserTab, BrowserViewportSlot,
};
use parking_lot::{Mutex, RwLock};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::webview::{Cookie, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, WebviewUrl};
use uuid::Uuid;

/// Injected into every Native WebView on page load.
/// Exposes `window.__fleetBrowser` for compact accessibility/DOM snapshots (`@e1`, `@e2`, ...),
/// React/Vue-safe filling, clicks, scrolling, console ring buffer, localStorage export/import,
/// AND a Shadow-DOM Orca-style Agent visual cursor / click ripple / typing highlight overlay.
pub const AGENT_BRIDGE_JS: &str = r##"
(function() {
  if (window.__fleetBrowser && window.__fleetBrowser.__v === 3) return true;

  const MAX_LOGS = 200;
  const logs = [];
  const refs = new Map();

  // -------------------------------------------------------------------------
  // Orca-Style Visual Agent Telemetry Overlay (Shadow DOM, zero DOM pollution)
  // -------------------------------------------------------------------------
  let overlayState = null;

  function ensureOverlay() {
    try {
      if (overlayState && overlayState.host && overlayState.host.isConnected) {
        return overlayState;
      }
      const parent = document.documentElement || document.body;
      if (!parent) return null;

      const existing = document.getElementById('__fleet-agent-overlay');
      if (existing) existing.remove();

      const host = document.createElement('div');
      host.id = '__fleet-agent-overlay';
      host.setAttribute('data-fleet-internal', '1');
      host.style.cssText =
        'position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;' +
        'pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important;' +
        'margin:0!important;padding:0!important;border:0!important;background:transparent!important;';

      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        :host { all: initial; }
        .wrap { position: fixed; inset: 0; pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
        .hl {
          position: fixed; left: 0; top: 0; width: 0; height: 0; border-radius: 8px;
          opacity: 0; pointer-events: none; box-sizing: border-box;
          transition: opacity 220ms ease, left 180ms cubic-bezier(.22,1,.36,1), top 180ms cubic-bezier(.22,1,.36,1), width 180ms cubic-bezier(.22,1,.36,1), height 180ms cubic-bezier(.22,1,.36,1);
        }
        .hl.click {
          border: 2px solid #0a84ff;
          background: rgba(10, 132, 255, 0.14);
          box-shadow: 0 0 0 3px rgba(10, 132, 255, 0.22), 0 6px 20px rgba(10, 132, 255, 0.24);
        }
        .hl.input {
          border: 2px solid #30d158;
          background: rgba(48, 209, 88, 0.13);
          box-shadow: 0 0 0 3px rgba(48, 209, 88, 0.22), 0 6px 20px rgba(48, 209, 88, 0.24);
        }
        .cursor {
          position: fixed; left: 0; top: 0; opacity: 0; pointer-events: none;
          transform: translate3d(-100px, -100px, 0);
          transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;
          will-change: transform, opacity;
        }
        .cursor svg {
          display: block; width: 24px; height: 24px;
          filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.38));
        }
        .badge {
          position: absolute; left: 18px; top: 18px;
          display: inline-flex; align-items: center; gap: 6px;
          max-width: 240px; padding: 4px 10px; border-radius: 999px;
          background: rgba(17, 24, 39, 0.92); color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, 0.18);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.32);
          font-size: 11.5px; font-weight: 600; line-height: 1.3;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .badge.flip-left { left: auto; right: 14px; }
        .badge.flip-top { top: auto; bottom: 20px; }
        .dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: #0a84ff; }
        .dot.input { background: #30d158; }
        .dot.key { background: #ff9f0a; }
        .dot.scroll { background: #bf5af2; }
        .ripple {
          position: fixed; width: 12px; height: 12px; margin-left: -6px; margin-top: -6px;
          border-radius: 50%; border: 2.5px solid #0a84ff; background: rgba(10, 132, 255, 0.25);
          pointer-events: none; animation: fleetRipple 560ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        @keyframes fleetRipple {
          0% { transform: scale(0.6); opacity: 0.95; }
          100% { transform: scale(3.8); opacity: 0; }
        }
        .hud {
          position: fixed; right: 12px; top: 12px;
          display: inline-flex; align-items: center; gap: 6px;
          padding: 5px 11px; border-radius: 999px;
          background: rgba(17, 24, 39, 0.88); color: #f8fafc;
          border: 1px solid rgba(10, 132, 255, 0.45);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
          font-size: 11px; font-weight: 600; opacity: 0;
          transform: translateY(-6px);
          transition: opacity 200ms ease, transform 200ms ease;
        }
        .hud.show { opacity: 1; transform: translateY(0); }
        .hud-dot {
          width: 7px; height: 7px; border-radius: 50%; background: #0a84ff;
          box-shadow: 0 0 8px #0a84ff;
        }
      `;

      const wrap = document.createElement('div');
      wrap.className = 'wrap';

      const hl = document.createElement('div');
      hl.className = 'hl click';

      const cursor = document.createElement('div');
      cursor.className = 'cursor';
      cursor.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
        '<path d="M4.5 3.2L19.4 10.6C20.2 11 20 12.2 19.1 12.4L13.1 13.7L10.3 19.2C9.9 20 8.7 19.8 8.5 18.9L4.5 3.2Z" ' +
        'fill="#0a84ff" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/></svg>';

      const badge = document.createElement('div');
      badge.className = 'badge';
      const dot = document.createElement('span');
      dot.className = 'dot';
      const badgeText = document.createElement('span');
      badge.appendChild(dot);
      badge.appendChild(badgeText);
      cursor.appendChild(badge);

      const hud = document.createElement('div');
      hud.className = 'hud';
      const hudDot = document.createElement('span');
      hudDot.className = 'hud-dot';
      const hudText = document.createElement('span');
      hud.appendChild(hudDot);
      hud.appendChild(hudText);

      wrap.appendChild(hl);
      wrap.appendChild(cursor);
      wrap.appendChild(hud);
      shadow.appendChild(style);
      shadow.appendChild(wrap);
      parent.appendChild(host);

      overlayState = {
        host,
        wrap,
        hl,
        cursor,
        badge,
        dot,
        badgeText,
        hud,
        hudText,
        lastX: Math.round(window.innerWidth * 0.5),
        lastY: Math.round(window.innerHeight * 0.35),
        hideCursorTimer: null,
        hideHlTimer: null,
        hideHudTimer: null,
      };
      return overlayState;
    } catch {
      return null;
    }
  }

  function showAgentVisual(opts) {
    const ov = ensureOverlay();
    if (!ov) return;
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const x = Math.max(8, Math.min(vw - 8, Number.isFinite(opts.x) ? opts.x : ov.lastX));
    const y = Math.max(8, Math.min(vh - 8, Number.isFinite(opts.y) ? opts.y : ov.lastY));
    ov.lastX = x;
    ov.lastY = y;

    const kind = opts.kind || 'click';
    ov.dot.className = 'dot ' + kind;
    ov.badgeText.textContent = String(opts.label || 'Agent 操作').slice(0, 48);
    ov.badge.classList.toggle('flip-left', x > vw - 220);
    ov.badge.classList.toggle('flip-top', y > vh - 72);

    ov.cursor.style.opacity = '1';
    ov.cursor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;

    if (ov.hideCursorTimer) clearTimeout(ov.hideCursorTimer);
    ov.hideCursorTimer = setTimeout(() => {
      if (ov.cursor) ov.cursor.style.opacity = '0';
    }, 5000);

    if (opts.rect && opts.rect.width > 0 && opts.rect.height > 0) {
      const pad = 4;
      ov.hl.className = 'hl ' + (kind === 'input' ? 'input' : 'click');
      ov.hl.style.left = Math.max(0, opts.rect.left - pad) + 'px';
      ov.hl.style.top = Math.max(0, opts.rect.top - pad) + 'px';
      ov.hl.style.width = (opts.rect.width + pad * 2) + 'px';
      ov.hl.style.height = (opts.rect.height + pad * 2) + 'px';
      ov.hl.style.opacity = '1';
      if (ov.hideHlTimer) clearTimeout(ov.hideHlTimer);
      ov.hideHlTimer = setTimeout(() => {
        if (ov.hl) ov.hl.style.opacity = '0';
      }, kind === 'input' ? 2400 : 1600);
    }

    if (opts.ripple) {
      const r = document.createElement('div');
      r.className = 'ripple';
      r.style.left = Math.round(x) + 'px';
      r.style.top = Math.round(y) + 'px';
      r.addEventListener('animationend', () => r.remove());
      ov.wrap.appendChild(r);
      setTimeout(() => r.remove(), 700);
    }
  }

  function showHudToast(text) {
    const ov = ensureOverlay();
    if (!ov) return;
    ov.hudText.textContent = String(text || '').slice(0, 60);
    ov.hud.classList.add('show');
    if (ov.hideHudTimer) clearTimeout(ov.hideHudTimer);
    ov.hideHudTimer = setTimeout(() => {
      if (ov.hud) ov.hud.classList.remove('show');
    }, 2000);
  }

  const origConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };

  function pushLog(level, args) {
    try {
      const text = Array.from(args).map((a) => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
      }).join(' ').slice(0, 1000);
      logs.push({ level, text, timestamp: Date.now() });
      if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    } catch {}
  }

  ['log', 'info', 'warn', 'error'].forEach((lvl) => {
    try {
      console[lvl] = function(...args) {
        pushLog(lvl, args);
        return origConsole[lvl](...args);
      };
    } catch {}
  });

  window.addEventListener('error', (e) => {
    pushLog('error', [e.message || 'Uncaught Error']);
  });
  window.addEventListener('unhandledrejection', (e) => {
    pushLog('error', ['UnhandledPromiseRejection:', String(e.reason || '')]);
  });

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isInteractive(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (['a', 'button', 'input', 'textarea', 'select', 'summary', 'option'].includes(tag)) {
      return !el.disabled;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option'].includes(role)) {
      return true;
    }
    if (el.isContentEditable) return true;
    const tabIdx = el.getAttribute('tabindex');
    if (tabIdx !== null && tabIdx !== '-1') return true;
    if (typeof el.onclick === 'function' || el.hasAttribute('onclick')) return true;
    return false;
  }

  function cleanText(s, maxLen) {
    return (s || '').replace(/\s+/g, ' ').trim().slice(0, maxLen || 120);
  }

  function labelFor(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return cleanText(aria, 100);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const target = document.getElementById(labelledBy);
      if (target) return cleanText(target.innerText || target.textContent, 100);
    }
    if (el.id) {
      try {
        const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (lbl) return cleanText(lbl.innerText || lbl.textContent, 100);
      } catch {}
    }
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) return cleanText(placeholder, 80);
    const title = el.getAttribute('title');
    if (title) return cleanText(title, 80);
    const alt = el.getAttribute('alt');
    if (alt) return cleanText(alt, 80);
    return cleanText(el.innerText || el.textContent, 100);
  }

  function roleFor(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.toLowerCase();
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['submit', 'button', 'reset'].includes(t)) return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'password') return 'password';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if (/^h[1-6]$/.test(tag)) return 'heading';
    return tag;
  }

  function detectAuthNotice() {
    const url = (location.href || '').toLowerCase();
    const title = (document.title || '').toLowerCase();
    const hasPw = Boolean(document.querySelector('input[type="password"]'));
    if (hasPw && /(login|signin|sign-in|auth|sso|oauth|account|passport)/.test(url + ' ' + title)) {
      return 'sign-in-page';
    }
    if (hasPw) return 'password-prompt-visible';
    return null;
  }

  function resolveTarget(target) {
    if (!target) return null;
    const raw = String(target).trim();
    const key = raw.startsWith('@') ? raw.slice(1) : raw;
    if (refs.has(key)) {
      const el = refs.get(key);
      if (el && el.isConnected) return el;
    }
    try {
      return document.querySelector(raw);
    } catch {
      return null;
    }
  }

  function snapshot(opts) {
    opts = opts || {};
    const interactiveOnly = opts.interactive !== false;
    const maxElements = opts.maxElements || 220;
    const root = opts.selector ? (document.querySelector(opts.selector) || document.body) : document.body;
    refs.clear();

    const lines = [];
    let counter = 0;

    if (!root) {
      return {
        url: location.href,
        title: document.title || '',
        snapshot: '(empty document)',
        elementCount: 0,
        authNotice: null,
      };
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node && counter < maxElements) {
      if (node.nodeType === 1 && node.getAttribute && node.getAttribute('data-fleet-internal') === '1') {
        node = walker.nextNode();
        continue;
      }
      if (node.nodeType === 1 && isVisible(node)) {
        const tag = node.tagName.toLowerCase();
        if (!['script', 'style', 'noscript', 'svg', 'path'].includes(tag)) {
          const inter = isInteractive(node);
          const isHeading = /^h[1-6]$/.test(tag);
          if (inter) {
            counter++;
            const refId = 'e' + counter;
            refs.set(refId, node);
            const role = roleFor(node);
            const name = labelFor(node);
            let extra = '';
            if (tag === 'input' || tag === 'textarea' || tag === 'select') {
              const t = (node.getAttribute('type') || '').toLowerCase();
              if (t === 'checkbox' || t === 'radio') {
                extra = node.checked ? ' [checked]' : ' [unchecked]';
              } else if (t === 'password') {
                extra = node.value ? ' [value=***]' : ' [empty]';
              } else if (node.value) {
                extra = ' [value=' + JSON.stringify(String(node.value).slice(0, 60)) + ']';
              }
            } else if (tag === 'a' && node.getAttribute('href')) {
              const href = node.getAttribute('href');
              if (href && !href.startsWith('javascript:')) {
                extra = ' -> ' + href.slice(0, 90);
              }
            }
            lines.push(`@${refId} [${role}] ${name ? JSON.stringify(name) : '(unlabeled)'}${extra}`);
          } else if (!interactiveOnly && isHeading) {
            const text = cleanText(node.innerText || node.textContent, 140);
            if (text) lines.push(`# ${tag.toUpperCase()} ${text}`);
          } else if (!interactiveOnly && ['p', 'li', 'td', 'th', 'label', 'span', 'div'].includes(tag)) {
            // Only emit leaf-ish text nodes to keep output concise
            if (node.children.length === 0) {
              const text = cleanText(node.textContent, 160);
              if (text.length >= 2) lines.push(`  ${text}`);
            }
          }
        }
      }
      node = walker.nextNode();
    }

    if (lines.length === 0) {
      const bodyText = cleanText(document.body.innerText || '', 1500);
      if (bodyText) lines.push(bodyText);
    }

    showHudToast(`Agent 正在读取页面 (${counter} 个可交互元素)`);

    return {
      url: location.href,
      title: document.title || '',
      snapshot: lines.join('\n'),
      elementCount: counter,
      authNotice: detectAuthNotice(),
    };
  }

  function click(target) {
    const el = resolveTarget(target);
    if (!el) return { ok: false, error: 'Element not found: ' + target };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const lbl = labelFor(el) || String(target);
    showAgentVisual({
      kind: 'click',
      x: cx,
      y: cy,
      rect,
      ripple: true,
      label: '点击 · ' + lbl.slice(0, 26),
    });
    try { el.focus(); } catch {}
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((type) => {
      try {
        el.dispatchEvent(new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: cx,
          clientY: cy,
        }));
      } catch {}
    });
    if (typeof el.click === 'function') {
      try { el.click(); } catch {}
    }
    return {
      ok: true,
      url: location.href,
      title: document.title || '',
      label: lbl,
      rect: { x: cx, y: cy },
    };
  }

  function getCenter(target) {
    const el = resolveTarget(target);
    if (!el) return { ok: false, error: 'Element not found: ' + target };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    return {
      ok: true,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      url: location.href,
      title: document.title || '',
    };
  }

  function applyValueToElement(el, strVal, badgePrefix) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const isPw = tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'password';
    const preview = isPw ? '••••••' : strVal.slice(0, 24);
    showAgentVisual({
      kind: 'input',
      x: rect.left + Math.min(rect.width * 0.5, 48),
      y: rect.top + rect.height / 2,
      rect,
      ripple: false,
      label: (badgePrefix || '输入') + ' · "' + preview + '"',
    });
    try { el.focus(); } catch {}

    if (el.isContentEditable) {
      el.textContent = strVal;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, url: location.href, title: document.title || '' };
    }

    if (tag === 'select') {
      el.value = strVal;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, url: location.href, title: document.title || '' };
    }

    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(el, strVal);
    } else {
      el.value = strVal;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, url: location.href, title: document.title || '' };
  }

  function fill(target, value) {
    const el = resolveTarget(target);
    if (!el) return { ok: false, error: 'Element not found: ' + target };
    const strVal = String(value == null ? '' : value);
    return applyValueToElement(el, strVal, '输入');
  }

  function typeText(text) {
    const el = document.activeElement;
    if (!el || el === document.body) {
      return { ok: false, error: 'No focused input element. Click or focus an element first.' };
    }
    const str = String(text || '');
    if (el.isContentEditable) {
      const rect = el.getBoundingClientRect();
      showAgentVisual({
        kind: 'input',
        x: rect.left + Math.min(rect.width * 0.5, 48),
        y: rect.top + rect.height / 2,
        rect,
        label: '键入 · "' + str.slice(0, 24) + '"',
      });
      document.execCommand('insertText', false, str);
      return { ok: true, url: location.href, title: document.title || '' };
    }
    const current = el.value || '';
    return applyValueToElement(el, current + str, '键入');
  }

  function pressKey(key) {
    const el = document.activeElement || document.body;
    const rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    showAgentVisual({
      kind: 'key',
      x: rect && rect.width > 0 ? rect.left + rect.width / 2 : undefined,
      y: rect && rect.height > 0 ? rect.top + rect.height / 2 : undefined,
      rect: rect && rect.width > 0 && el !== document.body ? rect : null,
      label: '按键 · ' + String(key),
    });
    const opts = { key: key, code: key, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
    if (key === 'Enter' && el && el.form && typeof el.form.requestSubmit === 'function') {
      try { el.form.requestSubmit(); } catch {}
    }
    return { ok: true, url: location.href, title: document.title || '' };
  }

  function scroll(direction, amount) {
    const dy = Number(amount || Math.round(window.innerHeight * 0.8));
    const dir = String(direction || 'down').toLowerCase();
    const dirLabel = dir === 'up' ? '向上' : dir === 'top' ? '回到顶部' : dir === 'bottom' ? '直达底部' : '向下';
    showAgentVisual({
      kind: 'scroll',
      x: Math.round((window.innerWidth || 800) * 0.5),
      y: Math.round((window.innerHeight || 600) * 0.5),
      label: '滚动 · ' + dirLabel,
    });
    if (dir === 'up') window.scrollBy(0, -dy);
    else if (dir === 'top') window.scrollTo(0, 0);
    else if (dir === 'bottom') window.scrollTo(0, document.body.scrollHeight);
    else window.scrollBy(0, dy);
    return {
      ok: true,
      url: location.href,
      title: document.title || '',
      scrollY: window.scrollY,
      scrollHeight: document.body ? document.body.scrollHeight : 0,
    };
  }

  function readText(maxChars) {
    const limit = Number(maxChars || 12000);
    const text = (document.body ? document.body.innerText : '').trim().slice(0, limit);
    return {
      ok: true,
      url: location.href,
      title: document.title || '',
      text,
    };
  }

  function getConsole(limit) {
    const n = Number(limit || 50);
    return logs.slice(-n);
  }

  function exportLocalStorage() {
    const items = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k !== null) {
          items.push({ name: k, value: localStorage.getItem(k) || '' });
        }
      }
    } catch {}
    return { origin: location.origin, localStorage: items };
  }

  function importLocalStorage(items) {
    let count = 0;
    try {
      for (const item of items || []) {
        if (item && typeof item.name === 'string') {
          localStorage.setItem(item.name, String(item.value == null ? '' : item.value));
          count++;
        }
      }
    } catch (e) {
      return { ok: false, count, error: String(e) };
    }
    return { ok: true, count };
  }

  function getState() {
    return {
      url: location.href,
      title: document.title || '',
      readyState: document.readyState,
    };
  }

  window.__fleetBrowser = {
    __v: 3,
    snapshot,
    click,
    getCenter,
    fill,
    typeText,
    pressKey,
    scroll,
    readText,
    getConsole,
    exportLocalStorage,
    importLocalStorage,
    getState,
  };
  return true;
})();
"##;

struct ManagedChrome {
    child: Option<Child>,
    port: u16,
    browser_name: String,
    profile_id: String,
    attached_external: bool,
}

struct BrowserInner {
    open: bool,
    engine: BrowserEngine,
    active_tab_id: Option<String>,
    active_profile_id: String,
    use_proxy: bool,
    tabs: Vec<BrowserTab>,
    profiles: Vec<BrowserProfile>,
    viewport_rect: BrowserRect,
    viewport_slots: Vec<BrowserViewportSlot>,
    viewport_visible: bool,
    chrome: Option<ManagedChrome>,
}

pub struct BrowserManager {
    app: RwLock<Option<AppHandle>>,
    config: Arc<RwLock<AppConfig>>,
    inner: RwLock<BrowserInner>,
    next_tab_seq: AtomicU64,
    chrome_lock: Mutex<()>,
}

impl BrowserManager {
    pub fn new(config: Arc<RwLock<AppConfig>>) -> Self {
        let profiles = load_profiles();
        let active_profile_id = profiles
            .first()
            .map(|p| p.id.clone())
            .unwrap_or_else(|| "default".to_string());

        let initial_use_proxy = config.read().browser_use_proxy;
        Self {
            app: RwLock::new(None),
            config,
            inner: RwLock::new(BrowserInner {
                open: false,
                engine: BrowserEngine::Native,
                active_tab_id: None,
                active_profile_id,
                use_proxy: initial_use_proxy,
                tabs: Vec::new(),
                profiles,
                viewport_rect: BrowserRect::default(),
                viewport_slots: Vec::new(),
                viewport_visible: false,
                chrome: None,
            }),
            next_tab_seq: AtomicU64::new(1),
            chrome_lock: Mutex::new(()),
        }
    }

    pub fn set_app_handle(&self, handle: AppHandle) {
        *self.app.write() = Some(handle);
    }

    pub fn get_state(&self) -> BrowserStateSummary {
        let g = self.inner.read();
        let effective_default_dir = config::effective_browser_data_dir(&self.config.read())
            .to_string_lossy()
            .to_string();
        let profiles: Vec<BrowserProfile> = g
            .profiles
            .iter()
            .cloned()
            .map(|mut p| {
                if p.id == "default" {
                    p.data_dir = effective_default_dir.clone();
                }
                p
            })
            .collect();
        BrowserStateSummary {
            open: g.open,
            engine: g.engine,
            active_tab_id: g.active_tab_id.clone(),
            active_profile_id: g.active_profile_id.clone(),
            tabs: g.tabs.clone(),
            profiles,
            cdp_connected: g.chrome.is_some(),
            cdp_port: g.chrome.as_ref().map(|c| c.port),
            cdp_browser_name: g.chrome.as_ref().map(|c| c.browser_name.clone()),
            use_proxy: g.use_proxy,
        }
    }

    fn resolve_profile_dir(&self, profile_id: &str) -> PathBuf {
        if profile_id == "default" {
            config::effective_browser_data_dir(&self.config.read())
        } else {
            profile_data_dir(profile_id)
        }
    }

    fn resolve_profile_state_file(&self, profile_id: &str) -> PathBuf {
        self.resolve_profile_dir(profile_id).join("state.json")
    }

    fn emit_state(&self) {
        if let Some(app) = self.app.read().clone() {
            let summary = self.get_state();
            let _ = app.emit("fleet://browser-state", summary);
        }
    }

    fn emit_activity(&self, tab_id: &str, action: &str, detail: impl Into<String>) {
        if let Some(app) = self.app.read().clone() {
            let _ = app.emit(
                "fleet://browser-activity",
                BrowserActivityEvent {
                    tab_id: tab_id.to_string(),
                    action: action.to_string(),
                    detail: detail.into(),
                    timestamp: Utc::now().timestamp_millis(),
                },
            );
        }
    }

    pub fn set_panel_open(&self, open: bool) {
        {
            let mut g = self.inner.write();
            g.open = open;
            if !open {
                g.viewport_visible = false;
            }
        }
        if !open {
            self.hide_all_native_webviews();
        } else {
            self.apply_native_visibility();
        }
        self.emit_state();
    }

    pub fn set_use_proxy(&self, use_proxy: bool) {
        self.inner.write().use_proxy = use_proxy;
        let updated_cfg = {
            let mut cfg = self.config.write();
            if cfg.browser_use_proxy != use_proxy {
                cfg.browser_use_proxy = use_proxy;
                let _ = config::save_config(&cfg);
                Some(cfg.clone())
            } else {
                None
            }
        };
        if let Some(cfg) = updated_cfg {
            if let Some(app) = self.app.read().clone() {
                let _ = app.emit("fleet://config-update", cfg);
            }
        }
        self.emit_state();
    }

    pub fn sync_use_proxy_from_config(&self, use_proxy: bool) {
        let changed = {
            let mut g = self.inner.write();
            if g.use_proxy != use_proxy {
                g.use_proxy = use_proxy;
                true
            } else {
                false
            }
        };
        if changed {
            self.emit_state();
        }
    }

    pub fn get_storage_info(&self) -> BrowserStorageInfo {
        let cfg = self.config.read().clone();
        let default_dir = config::default_browser_data_dir();
        let effective_dir = config::effective_browser_data_dir(&cfg);
        let is_custom = cfg
            .browser_data_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
        let open_tabs = self
            .inner
            .read()
            .tabs
            .iter()
            .filter(|t| t.engine == BrowserEngine::Native)
            .count();
        BrowserStorageInfo {
            config_dir: config::config_dir().to_string_lossy().to_string(),
            browser_data_dir: effective_dir.to_string_lossy().to_string(),
            default_browser_data_dir: default_dir.to_string_lossy().to_string(),
            is_custom_browser_dir: is_custom,
            browser_data_bytes: config::dir_size_bytes(&effective_dir),
            browser_open_tab_count: open_tabs,
        }
    }

    /// Safely migrates existing embedded browser data (WebView2/WKWebView user data, Cookies & login state)
    /// into a new custom directory (or back to the default directory when `target_dir` is None/empty).
    pub async fn migrate_browser_data_dir(
        &self,
        target_dir: Option<String>,
    ) -> Result<BrowserStorageMigrationResult> {
        let default_dir = config::default_browser_data_dir();
        let normalized_target = target_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| config::expand_path_tilde(s))
            .filter(|p| p != &default_dir);

        let old_dir = config::effective_browser_data_dir(&self.config.read());
        let new_dir = normalized_target.clone().unwrap_or_else(|| default_dir.clone());

        if paths_equal(&old_dir, &new_dir) {
            return Ok(BrowserStorageMigrationResult {
                old_dir: old_dir.to_string_lossy().to_string(),
                new_dir: new_dir.to_string_lossy().to_string(),
                files_copied: 0,
                bytes_copied: 0,
                tabs_reopened: 0,
            });
        }

        if new_dir.starts_with(&old_dir) || old_dir.starts_with(&new_dir) {
            return Err(anyhow!(
                "目标目录不能与当前浏览器数据目录互相嵌套，请选择一个独立文件夹"
            ));
        }

        // Snapshot open tabs and close native WebViews briefly so WebView2 releases SQLite/Cookie locks
        let (saved_tabs, was_open) = self.suspend_native_tabs_for_storage_op();
        if !saved_tabs.is_empty() {
            tokio::time::sleep(Duration::from_millis(450)).await;
        }

        let old_clone = old_dir.clone();
        let new_clone = new_dir.clone();
        let (files_copied, bytes_copied) = tokio::task::spawn_blocking(move || -> Result<(usize, u64)> {
            std::fs::create_dir_all(&new_clone)?;
            if old_clone.exists() {
                copy_browser_data_dir(&old_clone, &new_clone)
            } else {
                Ok((0, 0))
            }
        })
        .await
        .map_err(|e| anyhow!("Migration task failed: {}", e))??;

        let updated_cfg = {
            let mut cfg = self.config.write();
            cfg.browser_data_dir = normalized_target.map(|p| p.to_string_lossy().to_string());
            config::save_config(&cfg)?;
            cfg.clone()
        };
        if let Some(app) = self.app.read().clone() {
            let _ = app.emit("fleet://config-update", updated_cfg);
        }

        let reopened = self.restore_suspended_native_tabs(&saved_tabs, was_open);
        self.emit_state();

        Ok(BrowserStorageMigrationResult {
            old_dir: old_dir.to_string_lossy().to_string(),
            new_dir: new_dir.to_string_lossy().to_string(),
            files_copied,
            bytes_copied,
            tabs_reopened: reopened,
        })
    }

    /// Clears persisted Cookies, login sessions & WebView cache inside the active browser data directory.
    pub async fn clear_browser_data(&self) -> Result<u64> {
        let target_dir = config::effective_browser_data_dir(&self.config.read());
        let (saved_tabs, was_open) = self.suspend_native_tabs_for_storage_op();
        if !saved_tabs.is_empty() {
            tokio::time::sleep(Duration::from_millis(450)).await;
        }

        let dir_clone = target_dir.clone();
        let freed = tokio::task::spawn_blocking(move || -> Result<u64> {
            let mut total_freed = 0u64;
            let wv_dir = dir_clone.join("webview-data");
            if wv_dir.exists() {
                total_freed = total_freed.saturating_add(config::dir_size_bytes(&wv_dir));
                let _ = std::fs::remove_dir_all(&wv_dir);
            }
            let state_file = dir_clone.join("state.json");
            if state_file.exists() {
                if let Ok(m) = std::fs::metadata(&state_file) {
                    total_freed = total_freed.saturating_add(m.len());
                }
                let _ = std::fs::remove_file(&state_file);
            }
            let _ = std::fs::create_dir_all(&wv_dir);
            Ok(total_freed)
        })
        .await
        .map_err(|e| anyhow!("Clear task failed: {}", e))??;

        let _ = self.restore_suspended_native_tabs(&saved_tabs, was_open);
        self.emit_state();
        Ok(freed)
    }

    fn suspend_native_tabs_for_storage_op(&self) -> (Vec<(String, bool)>, bool) {
        let (saved, labels, was_open) = {
            let mut g = self.inner.write();
            let active_id = g.active_tab_id.clone();
            let mut saved = Vec::new();
            let mut labels = Vec::new();
            for t in &g.tabs {
                if t.engine == BrowserEngine::Native {
                    saved.push((t.url.clone(), active_id.as_deref() == Some(t.id.as_str())));
                    labels.push(webview_label(&t.id));
                }
            }
            g.tabs.retain(|t| t.engine != BrowserEngine::Native);
            g.active_tab_id = None;
            g.viewport_slots.clear();
            (saved, labels, g.open)
        };
        if let Some(app) = self.app.read().clone() {
            for label in labels {
                if let Some(wv) = app.get_webview(&label) {
                    let _ = wv.hide();
                    let _ = wv.close();
                }
            }
        }
        (saved, was_open)
    }

    fn restore_suspended_native_tabs(&self, saved: &[(String, bool)], was_open: bool) -> usize {
        let mut reopened = 0usize;
        for (url, was_active) in saved {
            if self.create_native_tab(url, "default", *was_active).is_ok() {
                reopened += 1;
            }
        }
        if !was_open {
            self.set_panel_open(false);
        }
        reopened
    }

    fn active_proxy_url(&self) -> Option<String> {
        let use_proxy = self.inner.read().use_proxy;
        if !use_proxy {
            return None;
        }
        let cfg = self.config.read();
        for cand in [
            &cfg.proxy.http_proxy,
            &cfg.proxy.https_proxy,
            &cfg.proxy.all_proxy,
        ] {
            let t = cand.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
        None
    }

    // -----------------------------------------------------------------------
    // Profile Management
    // -----------------------------------------------------------------------

    pub fn list_profiles(&self) -> Vec<BrowserProfile> {
        self.inner.read().profiles.clone()
    }

    pub fn create_profile(&self, name: &str, imported_from: Option<String>) -> Result<BrowserProfile> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(anyhow!("Profile name cannot be empty"));
        }
        let slug: String = trimmed
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let slug = slug.trim_matches('-').to_string();
        let base_id = if slug.is_empty() {
            format!("profile-{}", &Uuid::new_v4().to_string()[..6])
        } else {
            slug
        };

        let mut g = self.inner.write();
        let mut id = base_id.clone();
        let mut idx = 2;
        while g.profiles.iter().any(|p| p.id == id) {
            id = format!("{}-{}", base_id, idx);
            idx += 1;
        }

        let dir = profile_data_dir(&id);
        std::fs::create_dir_all(&dir)?;

        let profile = BrowserProfile {
            id: id.clone(),
            name: trimmed.to_string(),
            data_dir: dir.to_string_lossy().to_string(),
            imported_from,
            created_at: Utc::now().timestamp_millis(),
        };
        g.profiles.push(profile.clone());
        let to_save = g.profiles.clone();
        drop(g);

        save_profiles(&to_save)?;
        self.emit_state();
        Ok(profile)
    }

    pub fn delete_profile(&self, profile_id: &str) -> Result<Vec<BrowserProfile>> {
        if profile_id == "default" {
            return Err(anyhow!("Cannot delete the default browser profile"));
        }
        let mut g = self.inner.write();
        let before = g.profiles.len();
        g.profiles.retain(|p| p.id != profile_id);
        if g.profiles.len() == before {
            return Err(anyhow!("Profile '{}' not found", profile_id));
        }
        if g.active_profile_id == profile_id {
            g.active_profile_id = "default".to_string();
        }
        let to_save = g.profiles.clone();
        drop(g);

        let dir = profile_data_dir(profile_id);
        let _ = std::fs::remove_dir_all(&dir);
        save_profiles(&to_save)?;
        self.emit_state();
        Ok(to_save)
    }

    pub fn select_profile(&self, profile_id: &str) -> Result<BrowserStateSummary> {
        {
            let mut g = self.inner.write();
            if !g.profiles.iter().any(|p| p.id == profile_id) {
                return Err(anyhow!("Profile '{}' not found", profile_id));
            }
            g.active_profile_id = profile_id.to_string();
        }
        self.emit_state();
        Ok(self.get_state())
    }

    // -----------------------------------------------------------------------
    // Native Child WebView Layout & Visibility
    // -----------------------------------------------------------------------

    pub fn sync_bounds(&self, rect: BrowserRect, visible: bool) {
        {
            let mut g = self.inner.write();
            g.viewport_rect = rect;
            g.viewport_slots.clear();
            g.viewport_visible = visible;
        }
        self.apply_native_visibility();
    }

    /// Synchronizes 1 or multiple simultaneous Native WebView viewport rectangles (e.g. Split Browser view).
    pub fn sync_slots(&self, slots: Vec<BrowserViewportSlot>, visible: bool) {
        {
            let mut g = self.inner.write();
            if let Some(first) = slots.first() {
                g.viewport_rect = first.rect;
            }
            g.viewport_slots = slots;
            g.viewport_visible = visible;
        }
        self.apply_native_visibility();
    }

    fn hide_all_native_webviews(&self) {
        let Some(app) = self.app.read().clone() else {
            return;
        };
        let labels: Vec<String> = self
            .inner
            .read()
            .tabs
            .iter()
            .filter(|t| t.engine == BrowserEngine::Native)
            .map(|t| webview_label(&t.id))
            .collect();
        for label in labels {
            if let Some(wv) = app.get_webview(&label) {
                let _ = wv.hide();
            }
        }
    }

    fn apply_native_visibility(&self) {
        let Some(app) = self.app.read().clone() else {
            return;
        };
        let (open, engine, active_id, rect, slots, visible, native_tab_ids) = {
            let g = self.inner.read();
            let ids: Vec<String> = g
                .tabs
                .iter()
                .filter(|t| t.engine == BrowserEngine::Native)
                .map(|t| t.id.clone())
                .collect();
            (
                g.open,
                g.engine,
                g.active_tab_id.clone(),
                g.viewport_rect,
                g.viewport_slots.clone(),
                g.viewport_visible,
                ids,
            )
        };

        let base_show = open && engine == BrowserEngine::Native && visible;

        for tid in native_tab_ids {
            let label = webview_label(&tid);
            if let Some(wv) = app.get_webview(&label) {
                let target_rect = if !slots.is_empty() {
                    slots
                        .iter()
                        .find(|s| s.tab_id == tid)
                        .map(|s| s.rect)
                } else if active_id.as_deref() == Some(tid.as_str()) {
                    Some(rect)
                } else {
                    None
                };

                if let Some(r) = target_rect.filter(|r| base_show && r.width >= 40.0 && r.height >= 40.0) {
                    let bounds = Rect {
                        position: LogicalPosition::new(r.x, r.y).into(),
                        size: LogicalSize::new(r.width, r.height).into(),
                    };
                    let _ = wv.set_bounds(bounds);
                    let _ = wv.show();
                } else {
                    let _ = wv.hide();
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Engine Switching & Chrome CDP Lifecycle
    // -----------------------------------------------------------------------

    pub async fn switch_engine(
        &self,
        engine: BrowserEngine,
        attach_port: Option<u16>,
    ) -> Result<BrowserStateSummary> {
        {
            let mut g = self.inner.write();
            g.engine = engine;
        }
        if engine == BrowserEngine::Cdp {
            self.hide_all_native_webviews();
            self.ensure_cdp_connected(attach_port).await?;
            self.sync_cdp_tabs().await?;
        } else {
            self.apply_native_visibility();
        }
        self.emit_state();
        Ok(self.get_state())
    }

    pub async fn ensure_cdp_connected(&self, attach_port: Option<u16>) -> Result<u16> {
        let active_profile = self.inner.read().active_profile_id.clone();

        // Check existing connection
        if let Some(existing_port) = {
            let g = self.inner.read();
            g.chrome.as_ref().and_then(|c| {
                if attach_port.is_none()
                    && (c.attached_external || c.profile_id == active_profile)
                {
                    Some(c.port)
                } else if attach_port == Some(c.port) {
                    Some(c.port)
                } else {
                    None
                }
            })
        } {
            if cdp::get_version(existing_port).await.is_ok() {
                return Ok(existing_port);
            }
        }

        // If user explicitly asked to attach to an existing Chrome debug port
        if let Some(port) = attach_port {
            let ver = cdp::get_version(port).await.with_context(|| {
                format!(
                    "无法连接到 127.0.0.1:{}。请先用 --remote-debugging-port={} 启动 Chrome 或开启 chrome://inspect/#remote-debugging",
                    port, port
                )
            })?;
            let mut g = self.inner.write();
            if let Some(mut old) = g.chrome.take() {
                if let Some(mut child) = old.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            g.chrome = Some(ManagedChrome {
                child: None,
                port,
                browser_name: if ver.browser.is_empty() {
                    "Chrome (Attached)".into()
                } else {
                    ver.browser
                },
                profile_id: active_profile,
                attached_external: true,
            });
            return Ok(port);
        }

        // Otherwise spawn a dedicated managed Chromium/Chrome instance using the active profile's persistent user-data-dir
        let (browser_name, bin_path) = cdp::find_chromium_binary().ok_or_else(|| {
            anyhow!("未在本机找到 Chrome / Edge / Chromium，请安装 Chrome 或切回「内置 WebView」模式")
        })?;
        let port = cdp::pick_free_port()?;
        let data_dir = profile_data_dir(&active_profile).join("chrome-profile");
        let proxy_url = self.active_proxy_url();

        // Shut down any previous managed Chrome cleanly before switching profile
        {
            let _guard = self.chrome_lock.lock();
            let mut g = self.inner.write();
            if let Some(mut old) = g.chrome.take() {
                if let Some(mut child) = old.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }

        let child = cdp::launch_managed_chrome(
            &bin_path,
            port,
            &data_dir,
            proxy_url.as_deref(),
            "about:blank",
        )?;

        // Wait up to 8s for Chrome CDP HTTP endpoint to become ready
        let mut version = None;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if let Ok(v) = cdp::get_version(port).await {
                version = Some(v);
                break;
            }
        }

        let ver = match version {
            Some(v) => v,
            None => {
                let mut c = child;
                let _ = c.kill();
                let _ = c.wait();
                return Err(anyhow!(
                    "已启动 {}，但 8 秒内未响应 CDP 调试端口 {}",
                    browser_name,
                    port
                ));
            }
        };

        {
            let mut g = self.inner.write();
            g.chrome = Some(ManagedChrome {
                child: Some(child),
                port,
                browser_name: if ver.browser.is_empty() {
                    browser_name
                } else {
                    ver.browser
                },
                profile_id: active_profile.clone(),
                attached_external: false,
            });
        }

        // If this profile has a saved state.json, replay its cookies into the newly launched Chrome
        let saved_state_path = profile_state_file(&active_profile);
        if saved_state_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&saved_state_path) {
                if let Ok(state) = parse_storage_state_json(&raw) {
                    if !state.cookies.is_empty() {
                        let _ = self.apply_cookies_to_cdp(port, &state.cookies).await;
                    }
                }
            }
        }

        Ok(port)
    }

    pub async fn sync_cdp_tabs(&self) -> Result<Vec<BrowserTab>> {
        let (port, profile_id) = {
            let g = self.inner.read();
            let Some(c) = g.chrome.as_ref() else {
                return Ok(vec![]);
            };
            (c.port, g.active_profile_id.clone())
        };

        let targets = cdp::list_targets(port).await?;
        let mut g = self.inner.write();

        // Keep existing tab IDs for matching CDP target IDs
        let existing_map: HashMap<String, BrowserTab> = g
            .tabs
            .iter()
            .filter(|t| t.engine == BrowserEngine::Cdp)
            .filter_map(|t| t.cdp_target_id.clone().map(|cid| (cid, t.clone())))
            .collect();

        g.tabs.retain(|t| t.engine != BrowserEngine::Cdp);

        let mut synced = Vec::new();
        for tgt in targets {
            let tab = if let Some(mut prev) = existing_map.get(&tgt.id).cloned() {
                prev.title = if tgt.title.is_empty() {
                    prev.title
                } else {
                    tgt.title.clone()
                };
                prev.url = tgt.url.clone();
                prev
            } else {
                let seq = self.next_tab_seq.fetch_add(1, Ordering::Relaxed);
                BrowserTab {
                    id: format!("tab_{}", seq),
                    title: if tgt.title.is_empty() {
                        tgt.url.clone()
                    } else {
                        tgt.title.clone()
                    },
                    url: tgt.url.clone(),
                    engine: BrowserEngine::Cdp,
                    profile_id: profile_id.clone(),
                    loading: false,
                    can_go_back: false,
                    can_go_forward: false,
                    cdp_target_id: Some(tgt.id.clone()),
                    created_at: Utc::now().timestamp_millis(),
                }
            };
            g.tabs.push(tab.clone());
            synced.push(tab);
        }

        if g.engine == BrowserEngine::Cdp {
            let active_valid = g
                .active_tab_id
                .as_ref()
                .map(|id| g.tabs.iter().any(|t| &t.id == id && t.engine == BrowserEngine::Cdp))
                .unwrap_or(false);
            if !active_valid {
                g.active_tab_id = synced.first().map(|t| t.id.clone());
            }
        }
        Ok(synced)
    }

    // -----------------------------------------------------------------------
    // Tab Lifecycle (Native & CDP)
    // -----------------------------------------------------------------------

    pub async fn create_tab(
        &self,
        url: &str,
        engine_override: Option<BrowserEngine>,
        profile_override: Option<String>,
        focus: bool,
    ) -> Result<BrowserTab> {
        let normalized_url = normalize_url(url);
        let (engine, profile_id) = {
            let g = self.inner.read();
            let eng = engine_override.unwrap_or(g.engine);
            let prof = profile_override
                .filter(|p| g.profiles.iter().any(|x| &x.id == p))
                .unwrap_or_else(|| g.active_profile_id.clone());
            (eng, prof)
        };

        let tab = match engine {
            BrowserEngine::Native => {
                self.create_native_tab(&normalized_url, &profile_id, focus)?
            }
            BrowserEngine::Cdp => {
                let port = self.ensure_cdp_connected(None).await?;
                let tgt = cdp::new_target(port, &normalized_url).await?;
                let seq = self.next_tab_seq.fetch_add(1, Ordering::Relaxed);
                let tab = BrowserTab {
                    id: format!("tab_{}", seq),
                    title: if tgt.title.is_empty() {
                        normalized_url.clone()
                    } else {
                        tgt.title
                    },
                    url: normalized_url.clone(),
                    engine: BrowserEngine::Cdp,
                    profile_id: profile_id.clone(),
                    loading: true,
                    can_go_back: false,
                    can_go_forward: false,
                    cdp_target_id: Some(tgt.id.clone()),
                    created_at: Utc::now().timestamp_millis(),
                };
                {
                    let mut g = self.inner.write();
                    g.tabs.push(tab.clone());
                    if focus || g.active_tab_id.is_none() {
                        g.open = true;
                        g.engine = BrowserEngine::Cdp;
                        g.active_tab_id = Some(tab.id.clone());
                    }
                }
                if focus {
                    let _ = cdp::activate_target(port, &tgt.id).await;
                }
                tab
            }
        };

        self.emit_state();
        Ok(tab)
    }

    fn create_native_tab(
        &self,
        url_str: &str,
        profile_id: &str,
        focus: bool,
    ) -> Result<BrowserTab> {
        let app = self
            .app
            .read()
            .clone()
            .ok_or_else(|| anyhow!("Tauri AppHandle not initialized"))?;
        let main_window = app
            .get_window("main")
            .ok_or_else(|| anyhow!("Main window not found"))?;

        let parsed_url = Url::parse(url_str)
            .with_context(|| format!("Invalid browser URL: {}", url_str))?;

        let seq = self.next_tab_seq.fetch_add(1, Ordering::Relaxed);
        let tab_id = format!("tab_{}", seq);
        let label = webview_label(&tab_id);
        let data_dir = self.resolve_profile_dir(profile_id).join("webview-data");
        let _ = std::fs::create_dir_all(&data_dir);
        let profile_uuid = deterministic_profile_uuid(profile_id);

        let app_for_title = app.clone();
        let tab_id_title = tab_id.clone();

        let app_for_load = app.clone();
        let tab_id_load = tab_id.clone();

        let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed_url))
            .initialization_script(AGENT_BRIDGE_JS)
            .profile_identifier(profile_uuid)
            .data_directory(data_dir)
            .on_document_title_changed(move |_wv, title| {
                if let Some(state) = app_for_title.try_state::<crate::commands::AppState>() {
                    state.browser.update_tab_title(&tab_id_title, title);
                }
            })
            .on_page_load(move |_wv, payload| {
                if let Some(state) = app_for_load.try_state::<crate::commands::AppState>() {
                    let loading = matches!(payload.event(), PageLoadEvent::Started);
                    state
                        .browser
                        .update_tab_load(&tab_id_load, payload.url().to_string(), loading);
                }
            });

        if let Some(proxy_str) = self.active_proxy_url() {
            if let Ok(proxy_url) = Url::parse(&proxy_str) {
                builder = builder.proxy_url(proxy_url);
            }
        }

        let rect = self.inner.read().viewport_rect;
        let init_w = if rect.width >= 40.0 { rect.width } else { 640.0 };
        let init_h = if rect.height >= 40.0 { rect.height } else { 640.0 };
        let wv = main_window
            .add_child(
                builder,
                LogicalPosition::new(rect.x, rect.y),
                LogicalSize::new(init_w, init_h),
            )
            .map_err(|e| anyhow!("Failed to create embedded browser WebView: {}", e))?;

        let tab = BrowserTab {
            id: tab_id.clone(),
            title: url_str.to_string(),
            url: url_str.to_string(),
            engine: BrowserEngine::Native,
            profile_id: profile_id.to_string(),
            loading: true,
            can_go_back: false,
            can_go_forward: false,
            cdp_target_id: None,
            created_at: Utc::now().timestamp_millis(),
        };

        {
            let mut g = self.inner.write();
            g.tabs.push(tab.clone());
            if focus || g.active_tab_id.is_none() {
                g.open = true;
                g.engine = BrowserEngine::Native;
                g.active_tab_id = Some(tab.id.clone());
            }
        }

        // Apply any previously imported profile cookies automatically
        let saved_state_path = self.resolve_profile_state_file(profile_id);
        if saved_state_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&saved_state_path) {
                if let Ok(state) = parse_storage_state_json(&raw) {
                    for c in &state.cookies {
                        if let Some(tc) = to_tauri_cookie(c) {
                            let _ = wv.set_cookie(tc);
                        }
                    }
                }
            }
        }

        self.apply_native_visibility();
        Ok(tab)
    }

    fn update_tab_title(&self, tab_id: &str, title: String) {
        let mut changed = false;
        {
            let mut g = self.inner.write();
            if let Some(t) = g.tabs.iter_mut().find(|t| t.id == tab_id) {
                if !title.is_empty() && t.title != title {
                    t.title = title;
                    changed = true;
                }
            }
        }
        if changed {
            self.emit_state();
        }
    }

    fn update_tab_load(&self, tab_id: &str, url: String, loading: bool) {
        let mut changed = false;
        {
            let mut g = self.inner.write();
            if let Some(t) = g.tabs.iter_mut().find(|t| t.id == tab_id) {
                if t.url != url || t.loading != loading {
                    t.url = url;
                    t.loading = loading;
                    changed = true;
                }
            }
        }
        if changed {
            self.emit_state();
        }
    }

    pub async fn switch_tab(&self, tab_id: &str) -> Result<BrowserTab> {
        let tab = {
            let mut g = self.inner.write();
            let Some(found) = g.tabs.iter().find(|t| t.id == tab_id).cloned() else {
                return Err(anyhow!("Browser tab '{}' not found", tab_id));
            };
            g.active_tab_id = Some(found.id.clone());
            g.engine = found.engine;
            g.open = true;
            found
        };

        if tab.engine == BrowserEngine::Native {
            self.apply_native_visibility();
        } else {
            self.hide_all_native_webviews();
            let port_opt = self.inner.read().chrome.as_ref().map(|c| c.port);
            if let (Some(port), Some(cid)) = (port_opt, tab.cdp_target_id.as_deref()) {
                let _ = cdp::activate_target(port, cid).await;
            }
        }
        self.emit_state();
        Ok(tab)
    }

    pub async fn close_tab(&self, tab_id: &str) -> Result<BrowserStateSummary> {
        let removed = {
            let mut g = self.inner.write();
            let pos = g
                .tabs
                .iter()
                .position(|t| t.id == tab_id)
                .ok_or_else(|| anyhow!("Browser tab '{}' not found", tab_id))?;
            let tab = g.tabs.remove(pos);
            if g.active_tab_id.as_deref() == Some(tab_id) {
                g.active_tab_id = g
                    .tabs
                    .iter()
                    .find(|t| t.engine == g.engine)
                    .or_else(|| g.tabs.first())
                    .map(|t| t.id.clone());
            }
            tab
        };

        match removed.engine {
            BrowserEngine::Native => {
                if let Some(app) = self.app.read().clone() {
                    if let Some(wv) = app.get_webview(&webview_label(&removed.id)) {
                        let _ = wv.close();
                    }
                }
                self.apply_native_visibility();
            }
            BrowserEngine::Cdp => {
                let port_opt = self.inner.read().chrome.as_ref().map(|c| c.port);
                if let (Some(port), Some(cid)) = (port_opt, removed.cdp_target_id.as_deref()) {
                    let _ = cdp::close_target(port, cid).await;
                }
            }
        }

        self.emit_state();
        Ok(self.get_state())
    }

    // -----------------------------------------------------------------------
    // Navigation & Core Evaluation Helpers (Unified across Native + CDP)
    // -----------------------------------------------------------------------

    fn resolve_tab(&self, tab_id: Option<&str>) -> Result<BrowserTab> {
        let g = self.inner.read();
        let target_id = tab_id
            .map(|s| s.to_string())
            .or_else(|| g.active_tab_id.clone())
            .or_else(|| g.tabs.first().map(|t| t.id.clone()))
            .ok_or_else(|| {
                anyhow!("No open browser tab. Open one first with `fleet browser open <url>`.")
            })?;
        g.tabs
            .iter()
            .find(|t| t.id == target_id)
            .cloned()
            .ok_or_else(|| anyhow!("Browser tab '{}' not found", target_id))
    }

    async fn cdp_ws_for_tab(&self, tab: &BrowserTab) -> Result<(u16, String)> {
        let port = self
            .inner
            .read()
            .chrome
            .as_ref()
            .map(|c| c.port)
            .ok_or_else(|| anyhow!("Chrome CDP is not connected"))?;
        let cid = tab
            .cdp_target_id
            .as_deref()
            .ok_or_else(|| anyhow!("Tab '{}' has no CDP target ID", tab.id))?;
        let targets = cdp::list_targets(port).await?;
        let target = targets
            .into_iter()
            .find(|t| t.id == cid)
            .ok_or_else(|| anyhow!("Chrome tab '{}' is no longer open", tab.id))?;
        let ws = target
            .ws_debugger_url
            .ok_or_else(|| anyhow!("Chrome target '{}' has no WebSocket URL", cid))?;
        Ok((port, ws))
    }

    async fn eval_json_in_tab(&self, tab: &BrowserTab, js_expr: &str) -> Result<Value> {
        match tab.engine {
            BrowserEngine::Native => {
                let app = self
                    .app
                    .read()
                    .clone()
                    .ok_or_else(|| anyhow!("Tauri AppHandle not ready"))?;
                let wv = app
                    .get_webview(&webview_label(&tab.id))
                    .ok_or_else(|| anyhow!("Native WebView for tab '{}' not found", tab.id))?;

                let wrapped = format!(
                    "(function(){{ try {{ {bridge}; const __r = (function(){{ return ({expr}); }})(); return JSON.stringify({{ __ok: true, value: __r === undefined ? null : __r }}); }} catch(e) {{ return JSON.stringify({{ __ok: false, error: String(e && e.message ? e.message : e) }}); }} }})()",
                    bridge = AGENT_BRIDGE_JS,
                    expr = js_expr
                );

                let (tx, rx) = tokio::sync::oneshot::channel::<String>();
                let tx_slot = Arc::new(Mutex::new(Some(tx)));
                let tx_cb = tx_slot.clone();
                wv.eval_with_callback(wrapped, move |result_str| {
                    if let Some(sender) = tx_cb.lock().take() {
                        let _ = sender.send(result_str);
                    }
                })
                .map_err(|e| anyhow!("WebView eval failed: {}", e))?;

                let raw = tokio::time::timeout(Duration::from_secs(12), rx)
                    .await
                    .map_err(|_| anyhow!("Timed out waiting for WebView script evaluation"))?
                    .map_err(|_| anyhow!("WebView eval channel closed"))?;

                // `eval_with_callback` JSON-encodes the JS return value (so a returned string is double-quoted JSON)
                let decoded_str: String = match serde_json::from_str::<Value>(&raw) {
                    Ok(Value::String(s)) => s,
                    _ => raw,
                };
                let parsed: Value = serde_json::from_str(&decoded_str)
                    .with_context(|| format!("Failed to parse WebView result: {}", decoded_str))?;

                if parsed.get("__ok").and_then(|v| v.as_bool()) == Some(true) {
                    Ok(parsed.get("value").cloned().unwrap_or(Value::Null))
                } else {
                    let msg = parsed
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Script execution error");
                    Err(anyhow!("{}", msg))
                }
            }
            BrowserEngine::Cdp => {
                let (_port, ws) = self.cdp_ws_for_tab(tab).await?;
                let wrapped = format!(
                    "(async function(){{ try {{ {bridge}; const __r = await (async function(){{ return ({expr}); }})(); return JSON.stringify({{ __ok: true, value: __r === undefined ? null : __r }}); }} catch(e) {{ return JSON.stringify({{ __ok: false, error: String(e && e.message ? e.message : e) }}); }} }})()",
                    bridge = AGENT_BRIDGE_JS,
                    expr = js_expr
                );
                let res = cdp::cdp_call(
                    &ws,
                    "Runtime.evaluate",
                    json!({
                        "expression": wrapped,
                        "awaitPromise": true,
                        "returnByValue": true,
                    }),
                )
                .await?;
                let raw = res
                    .pointer("/result/value")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| anyhow!("Empty CDP Runtime.evaluate result: {}", res))?;
                let parsed: Value = serde_json::from_str(raw)?;
                if parsed.get("__ok").and_then(|v| v.as_bool()) == Some(true) {
                    Ok(parsed.get("value").cloned().unwrap_or(Value::Null))
                } else {
                    let msg = parsed
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("CDP script error");
                    Err(anyhow!("{}", msg))
                }
            }
        }
    }

    pub async fn navigate(&self, tab_id: Option<&str>, url: &str) -> Result<BrowserTab> {
        let normalized = normalize_url(url);
        let tab = match self.resolve_tab(tab_id) {
            Ok(t) => t,
            Err(_) => return self.create_tab(&normalized, None, None, true).await,
        };

        match tab.engine {
            BrowserEngine::Native => {
                let app = self
                    .app
                    .read()
                    .clone()
                    .ok_or_else(|| anyhow!("Tauri AppHandle not ready"))?;
                let wv = app
                    .get_webview(&webview_label(&tab.id))
                    .ok_or_else(|| anyhow!("Native WebView '{}' not found", tab.id))?;
                let parsed = Url::parse(&normalized)?;
                wv.navigate(parsed)
                    .map_err(|e| anyhow!("Failed to navigate WebView: {}", e))?;
                self.update_tab_load(&tab.id, normalized.clone(), true);
            }
            BrowserEngine::Cdp => {
                let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
                cdp::cdp_call(&ws, "Page.navigate", json!({ "url": normalized })).await?;
                tokio::time::sleep(Duration::from_millis(350)).await;
                let _ = self.sync_cdp_tabs().await;
            }
        }

        let updated = self.resolve_tab(Some(&tab.id))?;
        self.emit_activity(&tab.id, "navigate", format!("打开 {}", normalized));
        self.emit_state();
        Ok(updated)
    }

    pub async fn go_back(&self, tab_id: Option<&str>) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let _ = self.eval_json_in_tab(&tab, "(history.back(), true)").await?;
        tokio::time::sleep(Duration::from_millis(250)).await;
        if tab.engine == BrowserEngine::Cdp {
            let _ = self.sync_cdp_tabs().await;
        }
        let state = self.eval_json_in_tab(&tab, "window.__fleetBrowser.getState()").await.unwrap_or_default();
        Ok(self.make_action_result(&tab, true, state, None))
    }

    pub async fn go_forward(&self, tab_id: Option<&str>) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let _ = self.eval_json_in_tab(&tab, "(history.forward(), true)").await?;
        tokio::time::sleep(Duration::from_millis(250)).await;
        if tab.engine == BrowserEngine::Cdp {
            let _ = self.sync_cdp_tabs().await;
        }
        let state = self.eval_json_in_tab(&tab, "window.__fleetBrowser.getState()").await.unwrap_or_default();
        Ok(self.make_action_result(&tab, true, state, None))
    }

    pub async fn reload(&self, tab_id: Option<&str>) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        match tab.engine {
            BrowserEngine::Native => {
                let _ = self.eval_json_in_tab(&tab, "(location.reload(), true)").await?;
            }
            BrowserEngine::Cdp => {
                let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
                let _ = cdp::cdp_call(&ws, "Page.reload", json!({})).await?;
            }
        }
        Ok(self.make_action_result(&tab, true, json!({ "reloaded": true }), None))
    }

    // -----------------------------------------------------------------------
    // Agent Browser Automation Actions
    // -----------------------------------------------------------------------

    pub async fn snapshot(
        &self,
        tab_id: Option<&str>,
        interactive_only: bool,
        selector: Option<&str>,
    ) -> Result<BrowserSnapshotResult> {
        let tab = self.resolve_tab(tab_id)?;
        let opts = json!({
            "interactive": interactive_only,
            "selector": selector,
            "maxElements": 220,
        });
        let expr = format!("window.__fleetBrowser.snapshot({})", opts);
        let val = self.eval_json_in_tab(&tab, &expr).await?;

        let url = val
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or(&tab.url)
            .to_string();
        let title = val
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(&tab.title)
            .to_string();
        let snapshot_text = val
            .get("snapshot")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let element_count = val
            .get("elementCount")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;
        let auth_notice = val
            .get("authNotice")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        self.update_tab_title(&tab.id, title.clone());
        self.emit_activity(
            &tab.id,
            "snapshot",
            format!("扫描页面（{} 个元素）", element_count),
        );
        Ok(BrowserSnapshotResult {
            tab_id: tab.id,
            engine: tab.engine,
            url,
            title,
            snapshot: snapshot_text,
            element_count,
            auth_notice,
        })
    }

    pub async fn click(&self, tab_id: Option<&str>, target: &str) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let target_json = serde_json::to_string(target)?;

        if tab.engine == BrowserEngine::Cdp {
            // Compute element center and send real trusted CDP mouse click!
            let center_expr = format!("window.__fleetBrowser.getCenter({})", target_json);
            let center = self.eval_json_in_tab(&tab, &center_expr).await?;
            if center.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                let err = center
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Element not found")
                    .to_string();
                return Ok(self.make_action_result(&tab, false, center, Some(err)));
            }
            let x = center.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let y = center.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
            cdp::cdp_call_batch(
                &ws,
                vec![
                    (
                        "Input.dispatchMouseEvent".into(),
                        json!({ "type": "mouseMoved", "x": x, "y": y }),
                    ),
                    (
                        "Input.dispatchMouseEvent".into(),
                        json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 }),
                    ),
                    (
                        "Input.dispatchMouseEvent".into(),
                        json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 }),
                    ),
                ],
            )
            .await?;
            tokio::time::sleep(Duration::from_millis(220)).await;
            let _ = self.sync_cdp_tabs().await;
            let state = self
                .eval_json_in_tab(&tab, "window.__fleetBrowser.getState()")
                .await
                .unwrap_or(center);
            return Ok(self.make_action_result(&tab, true, state, None));
        }

        let expr = format!("window.__fleetBrowser.click({})", target_json);
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        let err = val.get("error").and_then(|v| v.as_str()).map(String::from);
        if ok {
            let lbl = val
                .get("label")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(target);
            self.emit_activity(&tab.id, "click", format!("点击 {}", lbl));
        }
        Ok(self.make_action_result(&tab, ok, val, err))
    }

    pub async fn fill(
        &self,
        tab_id: Option<&str>,
        target: &str,
        value: &str,
    ) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let expr = format!(
            "window.__fleetBrowser.fill({}, {})",
            serde_json::to_string(target)?,
            serde_json::to_string(value)?
        );
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        let err = val.get("error").and_then(|v| v.as_str()).map(String::from);
        if ok {
            let preview: String = value.chars().take(24).collect();
            self.emit_activity(&tab.id, "fill", format!("输入 \"{}\"", preview));
        }
        Ok(self.make_action_result(&tab, ok, val, err))
    }

    pub async fn type_text(&self, tab_id: Option<&str>, text: &str) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        if tab.engine == BrowserEngine::Cdp {
            let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
            cdp::cdp_call(&ws, "Input.insertText", json!({ "text": text })).await?;
            let state = self
                .eval_json_in_tab(&tab, "window.__fleetBrowser.getState()")
                .await
                .unwrap_or_default();
            return Ok(self.make_action_result(&tab, true, state, None));
        }
        let expr = format!(
            "window.__fleetBrowser.typeText({})",
            serde_json::to_string(text)?
        );
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        let err = val.get("error").and_then(|v| v.as_str()).map(String::from);
        if ok {
            let preview: String = text.chars().take(24).collect();
            self.emit_activity(&tab.id, "type", format!("键入 \"{}\"", preview));
        }
        Ok(self.make_action_result(&tab, ok, val, err))
    }

    pub async fn press_key(&self, tab_id: Option<&str>, key: &str) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        if tab.engine == BrowserEngine::Cdp {
            let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
            let text_val = if key.len() == 1 { key } else if key == "Enter" { "\r" } else { "" };
            cdp::cdp_call_batch(
                &ws,
                vec![
                    (
                        "Input.dispatchKeyEvent".into(),
                        json!({ "type": "keyDown", "key": key, "text": text_val }),
                    ),
                    (
                        "Input.dispatchKeyEvent".into(),
                        json!({ "type": "keyUp", "key": key }),
                    ),
                ],
            )
            .await?;
            tokio::time::sleep(Duration::from_millis(180)).await;
            let state = self
                .eval_json_in_tab(&tab, "window.__fleetBrowser.getState()")
                .await
                .unwrap_or_default();
            return Ok(self.make_action_result(&tab, true, state, None));
        }
        let expr = format!(
            "window.__fleetBrowser.pressKey({})",
            serde_json::to_string(key)?
        );
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        let err = val.get("error").and_then(|v| v.as_str()).map(String::from);
        if ok {
            self.emit_activity(&tab.id, "key", format!("按键 {}", key));
        }
        Ok(self.make_action_result(&tab, ok, val, err))
    }

    pub async fn scroll(
        &self,
        tab_id: Option<&str>,
        direction: &str,
        amount: Option<i32>,
    ) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let expr = format!(
            "window.__fleetBrowser.scroll({}, {})",
            serde_json::to_string(direction)?,
            amount.map(|a| a.to_string()).unwrap_or_else(|| "null".into())
        );
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        let dir_cn = match direction.to_ascii_lowercase().as_str() {
            "up" => "向上滚动",
            "top" => "回到顶部",
            "bottom" => "滚到底部",
            _ => "向下滚动",
        };
        self.emit_activity(&tab.id, "scroll", dir_cn);
        Ok(self.make_action_result(&tab, true, val, None))
    }

    pub async fn read_text(
        &self,
        tab_id: Option<&str>,
        max_chars: Option<usize>,
    ) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let expr = format!(
            "window.__fleetBrowser.readText({})",
            max_chars.unwrap_or(12000)
        );
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        Ok(self.make_action_result(&tab, true, val, None))
    }

    pub async fn eval_js(
        &self,
        tab_id: Option<&str>,
        expression: &str,
    ) -> Result<BrowserActionResult> {
        let tab = self.resolve_tab(tab_id)?;
        let val = self.eval_json_in_tab(&tab, expression).await?;
        Ok(self.make_action_result(&tab, true, val, None))
    }

    pub async fn get_console(
        &self,
        tab_id: Option<&str>,
        limit: Option<usize>,
    ) -> Result<Vec<BrowserConsoleEntry>> {
        let tab = self.resolve_tab(tab_id)?;
        let expr = format!("window.__fleetBrowser.getConsole({})", limit.unwrap_or(50));
        let val = self.eval_json_in_tab(&tab, &expr).await?;
        let entries: Vec<BrowserConsoleEntry> = serde_json::from_value(val).unwrap_or_default();
        Ok(entries)
    }

    /// Capture a PNG screenshot (base64) of the active tab. Full pixel-accurate capture in CDP mode.
    pub async fn capture_screenshot(
        &self,
        tab_id: Option<&str>,
        format: Option<&str>,
        quality: Option<u8>,
    ) -> Result<Value> {
        let tab = self.resolve_tab(tab_id)?;
        if tab.engine == BrowserEngine::Cdp {
            let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
            let fmt = match format.unwrap_or("png") {
                "jpeg" | "jpg" => "jpeg",
                _ => "png",
            };
            let mut params = json!({ "format": fmt });
            if fmt == "jpeg" {
                params["quality"] = json!(quality.unwrap_or(75));
            }
            let res = cdp::cdp_call(&ws, "Page.captureScreenshot", params).await?;
            let data_b64 = res
                .get("data")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("CDP Page.captureScreenshot returned no image data"))?;
            return Ok(json!({
                "ok": true,
                "tab_id": tab.id,
                "engine": "cdp",
                "format": fmt,
                "url": tab.url,
                "title": tab.title,
                "image_b64": data_b64,
            }));
        }

        Err(anyhow!(
            "截图功能需要 Chrome CDP 模式（点击浏览器顶部「Chrome CDP」即可无感切换并获取像素级截图）"
        ))
    }

    /// Forward interactive mouse click / wheel from embedded CDP preview canvas into Chrome.
    pub async fn cdp_interact(
        &self,
        tab_id: Option<&str>,
        kind: &str,
        x: f64,
        y: f64,
        delta_y: Option<f64>,
        text: Option<&str>,
        key: Option<&str>,
    ) -> Result<()> {
        let tab = self.resolve_tab(tab_id)?;
        if tab.engine != BrowserEngine::Cdp {
            return Ok(());
        }
        let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
        match kind {
            "click" => {
                cdp::cdp_call_batch(
                    &ws,
                    vec![
                        (
                            "Input.dispatchMouseEvent".into(),
                            json!({ "type": "mouseMoved", "x": x, "y": y }),
                        ),
                        (
                            "Input.dispatchMouseEvent".into(),
                            json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 }),
                        ),
                        (
                            "Input.dispatchMouseEvent".into(),
                            json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 }),
                        ),
                    ],
                )
                .await?;
            }
            "wheel" => {
                cdp::cdp_call(
                    &ws,
                    "Input.dispatchMouseEvent",
                    json!({
                        "type": "mouseWheel",
                        "x": x,
                        "y": y,
                        "deltaX": 0.0,
                        "deltaY": delta_y.unwrap_or(120.0),
                    }),
                )
                .await?;
            }
            "text" => {
                if let Some(t) = text {
                    cdp::cdp_call(&ws, "Input.insertText", json!({ "text": t })).await?;
                }
            }
            "key" => {
                if let Some(k) = key {
                    let t = if k == "Enter" { "\r" } else { "" };
                    cdp::cdp_call_batch(
                        &ws,
                        vec![
                            (
                                "Input.dispatchKeyEvent".into(),
                                json!({ "type": "keyDown", "key": k, "text": t }),
                            ),
                            (
                                "Input.dispatchKeyEvent".into(),
                                json!({ "type": "keyUp", "key": k }),
                            ),
                        ],
                    )
                    .await?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // User Identity / Cookie / LocalStorage Import & Export
    // -----------------------------------------------------------------------

    /// Import Cookies & LocalStorage from Playwright `state.json`, Cookie-Editor JSON array,
    /// or Netscape `cookies.txt` into the selected profile + currently open tabs!
    pub async fn import_storage_state(
        &self,
        profile_id: Option<&str>,
        raw_input: &str,
        source_label: Option<String>,
    ) -> Result<BrowserImportResult> {
        let state = parse_storage_state_json(raw_input)?;
        let pid = profile_id
            .map(|s| s.to_string())
            .unwrap_or_else(|| self.inner.read().active_profile_id.clone());

        if !self.inner.read().profiles.iter().any(|p| p.id == pid) {
            return Err(anyhow!("Profile '{}' not found", pid));
        }

        // Persist merged state into profile state.json
        let state_path = self.resolve_profile_state_file(&pid);
        if let Some(parent) = state_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut merged = if state_path.exists() {
            std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|s| parse_storage_state_json(&s).ok())
                .unwrap_or_default()
        } else {
            BrowserStorageState::default()
        };
        for c in &state.cookies {
            merged
                .cookies
                .retain(|old| !(old.name == c.name && old.domain == c.domain && old.path == c.path));
            merged.cookies.push(c.clone());
        }
        for o in &state.origins {
            merged.origins.retain(|old| old.origin != o.origin);
            merged.origins.push(o.clone());
        }
        std::fs::write(&state_path, serde_json::to_string_pretty(&merged)?)?;

        // Update imported_from metadata on profile
        if let Some(src) = source_label {
            let mut g = self.inner.write();
            if let Some(p) = g.profiles.iter_mut().find(|p| p.id == pid) {
                p.imported_from = Some(src);
            }
            let _ = save_profiles(&g.profiles);
        }

        let mut notes = Vec::new();
        let mut cookies_applied = 0usize;
        let mut origins_applied = 0usize;

        // 1) Inject cookies into any live Native WebViews bound to this profile
        if let Some(app) = self.app.read().clone() {
            let native_tabs: Vec<BrowserTab> = self
                .inner
                .read()
                .tabs
                .iter()
                .filter(|t| t.engine == BrowserEngine::Native && t.profile_id == pid)
                .cloned()
                .collect();
            for tab in &native_tabs {
                if let Some(wv) = app.get_webview(&webview_label(&tab.id)) {
                    let mut per_tab = 0;
                    for c in &state.cookies {
                        if let Some(tc) = to_tauri_cookie(c) {
                            if wv.set_cookie(tc).is_ok() {
                                per_tab += 1;
                            }
                        }
                    }
                    cookies_applied = cookies_applied.max(per_tab);
                }
            }
        }

        // 2) Inject cookies into live Chrome CDP if connected on this profile
        let cdp_port = self
            .inner
            .read()
            .chrome
            .as_ref()
            .map(|c| c.port);
        if let Some(port) = cdp_port {
            if let Ok(n) = self.apply_cookies_to_cdp(port, &state.cookies).await {
                cookies_applied = cookies_applied.max(n);
            }
        }

        // 3) Inject matching localStorage origins into any currently open tabs
        let open_tabs = self.inner.read().tabs.clone();
        for origin_entry in &state.origins {
            for tab in &open_tabs {
                if tab.url.starts_with(&origin_entry.origin) {
                    let items_json = serde_json::to_string(&origin_entry.local_storage)?;
                    let expr = format!("window.__fleetBrowser.importLocalStorage({})", items_json);
                    if self.eval_json_in_tab(tab, &expr).await.is_ok() {
                        origins_applied += 1;
                    }
                }
            }
        }

        if cookies_applied == 0 && !state.cookies.is_empty() {
            notes.push("已保存到该 Profile 档案；打开对应网站标签页时会自动注入。".into());
        } else if !state.cookies.is_empty() {
            notes.push("已实时写入当前浏览器 Cookie 存储（包含 HttpOnly），刷新页面即可生效。".into());
        }
        if !state.origins.is_empty() && origins_applied == 0 {
            notes.push("LocalStorage 已保存到 Profile 档案；打开对应域名后再点一次导入或刷新即可写入。".into());
        }

        self.emit_state();
        Ok(BrowserImportResult {
            ok: true,
            profile_id: pid,
            cookies_imported: state.cookies.len(),
            origins_imported: state.origins.len(),
            notes,
        })
    }

    /// Export current Cookies + active tab LocalStorage in Playwright-compatible `state.json` format.
    pub async fn export_storage_state(&self, tab_id: Option<&str>) -> Result<BrowserStorageState> {
        let mut cookies = Vec::new();
        let mut origins = Vec::new();

        if let Ok(tab) = self.resolve_tab(tab_id) {
            match tab.engine {
                BrowserEngine::Native => {
                    let app_opt = self.app.read().clone();
                    if let Some(app) = app_opt {
                        if let Some(wv) = app.get_webview(&webview_label(&tab.id)) {
                            let wv_clone = wv.clone();
                            let raw_cookies = tokio::task::spawn_blocking(move || wv_clone.cookies())
                                .await
                                .map_err(|e| anyhow!("{}", e))?
                                .map_err(|e| anyhow!("Failed to read WebView cookies: {}", e))?;
                            for c in raw_cookies {
                                cookies.push(BrowserCookie {
                                    name: c.name().to_string(),
                                    value: c.value().to_string(),
                                    domain: c.domain().unwrap_or("").to_string(),
                                    path: c.path().unwrap_or("/").to_string(),
                                    expires: None,
                                    http_only: c.http_only().unwrap_or(false),
                                    secure: c.secure().unwrap_or(false),
                                    same_site: c.same_site().map(|s| format!("{:?}", s)),
                                    url: None,
                                });
                            }
                        }
                    }
                }
                BrowserEngine::Cdp => {
                    let (_port, ws) = self.cdp_ws_for_tab(&tab).await?;
                    let res = cdp::cdp_call(&ws, "Network.getAllCookies", json!({})).await?;
                    if let Some(arr) = res.get("cookies").and_then(|v| v.as_array()) {
                        for item in arr {
                            cookies.push(BrowserCookie {
                                name: item.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                                value: item.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                                domain: item.get("domain").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                                path: item.get("path").and_then(|v| v.as_str()).unwrap_or("/").to_string(),
                                expires: item.get("expires").and_then(|v| v.as_f64()),
                                http_only: item.get("httpOnly").and_then(|v| v.as_bool()).unwrap_or(false),
                                secure: item.get("secure").and_then(|v| v.as_bool()).unwrap_or(false),
                                same_site: item.get("sameSite").and_then(|v| v.as_str()).map(String::from),
                                url: None,
                            });
                        }
                    }
                }
            }

            if let Ok(ls_val) = self
                .eval_json_in_tab(&tab, "window.__fleetBrowser.exportLocalStorage()")
                .await
            {
                if let Ok(entry) = serde_json::from_value::<BrowserOriginStorage>(ls_val) {
                    if !entry.origin.is_empty() && entry.origin != "null" {
                        origins.push(entry);
                    }
                }
            }
        } else {
            // Fall back to saved profile state file if no tab is open yet
            let pid = self.inner.read().active_profile_id.clone();
            let path = profile_state_file(&pid);
            if path.exists() {
                if let Ok(raw) = std::fs::read_to_string(&path) {
                    if let Ok(saved) = parse_storage_state_json(&raw) {
                        return Ok(saved);
                    }
                }
            }
        }

        Ok(BrowserStorageState { cookies, origins })
    }

    async fn apply_cookies_to_cdp(&self, port: u16, cookies: &[BrowserCookie]) -> Result<usize> {
        let targets = cdp::list_targets(port).await?;
        let Some(ws) = targets.into_iter().find_map(|t| t.ws_debugger_url) else {
            return Ok(0);
        };
        let cdp_cookies: Vec<Value> = cookies
            .iter()
            .filter(|c| !c.name.is_empty() && (!c.domain.is_empty() || c.url.is_some()))
            .map(|c| {
                let mut obj = json!({
                    "name": c.name,
                    "value": c.value,
                    "path": if c.path.is_empty() { "/" } else { &c.path },
                    "secure": c.secure,
                    "httpOnly": c.http_only,
                });
                if !c.domain.is_empty() {
                    obj["domain"] = json!(c.domain);
                }
                if let Some(u) = &c.url {
                    obj["url"] = json!(u);
                }
                if let Some(exp) = c.expires {
                    if exp > 0.0 {
                        obj["expires"] = json!(exp);
                    }
                }
                if let Some(ss) = normalize_same_site(c.same_site.as_deref()) {
                    obj["sameSite"] = json!(ss);
                }
                obj
            })
            .collect();
        let count = cdp_cookies.len();
        if count > 0 {
            let _ = cdp::cdp_call(&ws, "Network.setCookies", json!({ "cookies": cdp_cookies })).await?;
        }
        Ok(count)
    }

    fn make_action_result(
        &self,
        tab: &BrowserTab,
        ok: bool,
        data: Value,
        error: Option<String>,
    ) -> BrowserActionResult {
        let url = data
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or(&tab.url)
            .to_string();
        let title = data
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(&tab.title)
            .to_string();
        BrowserActionResult {
            ok,
            tab_id: tab.id.clone(),
            url,
            title,
            data,
            error,
        }
    }

    pub fn shutdown(&self) {
        let mut g = self.inner.write();
        if let Some(mut chrome) = g.chrome.take() {
            if let Some(mut child) = chrome.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers: Profile Storage, Cookie Parsing, URL Normalization
// ---------------------------------------------------------------------------

fn webview_label(tab_id: &str) -> String {
    format!("fleet-browser-{}", tab_id)
}

pub fn profiles_root_dir() -> PathBuf {
    config::config_dir().join("browser-profiles")
}

fn profile_data_dir(profile_id: &str) -> PathBuf {
    profiles_root_dir().join(profile_id)
}

fn paths_equal(a: &std::path::Path, b: &std::path::Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        a.to_string_lossy()
            .trim_end_matches(&['\\', '/'][..])
            .eq_ignore_ascii_case(b.to_string_lossy().trim_end_matches(&['\\', '/'][..]))
    }
    #[cfg(not(target_os = "windows"))]
    {
        a == b
    }
}

fn should_skip_migration_entry(name: &str) -> bool {
    matches!(
        name,
        "LOCK"
            | "SingletonLock"
            | "SingletonCookie"
            | "SingletonSocket"
            | "Crashpad"
            | "GPUCache"
            | "GrShaderCache"
            | "GraphiteDawnCache"
            | "ShaderCache"
            | "Code Cache"
            | "DawnGraphiteCache"
            | "DawnWebGPUCache"
    )
}

fn copy_browser_data_dir(src: &std::path::Path, dst: &std::path::Path) -> Result<(usize, u64)> {
    let mut files = 0usize;
    let mut bytes = 0u64;
    std::fs::create_dir_all(dst)?;
    let Ok(entries) = std::fs::read_dir(src) else {
        return Ok((0, 0));
    };
    for entry in entries.flatten() {
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy();
        if should_skip_migration_entry(&name) {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(&name_os);
        let Ok(meta) = std::fs::symlink_metadata(&src_path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if let Ok((sub_f, sub_b)) = copy_browser_data_dir(&src_path, &dst_path) {
                files += sub_f;
                bytes = bytes.saturating_add(sub_b);
            }
        } else if meta.is_file() {
            if let Ok(n) = std::fs::copy(&src_path, &dst_path) {
                files += 1;
                bytes = bytes.saturating_add(n);
            }
        }
    }
    Ok((files, bytes))
}

fn profile_state_file(profile_id: &str) -> PathBuf {
    profile_data_dir(profile_id).join("state.json")
}

fn profiles_meta_file() -> PathBuf {
    profiles_root_dir().join("profiles.json")
}

fn load_profiles() -> Vec<BrowserProfile> {
    let meta = profiles_meta_file();
    if let Ok(raw) = std::fs::read_to_string(&meta) {
        if let Ok(mut list) = serde_json::from_str::<Vec<BrowserProfile>>(&raw) {
            if !list.iter().any(|p| p.id == "default") {
                list.insert(0, default_profile());
            }
            return list;
        }
    }
    let list = vec![default_profile()];
    let _ = save_profiles(&list);
    list
}

fn default_profile() -> BrowserProfile {
    let dir = profile_data_dir("default");
    let _ = std::fs::create_dir_all(&dir);
    BrowserProfile {
        id: "default".to_string(),
        name: "默认账号".to_string(),
        data_dir: dir.to_string_lossy().to_string(),
        imported_from: None,
        created_at: Utc::now().timestamp_millis(),
    }
}

fn save_profiles(profiles: &[BrowserProfile]) -> Result<()> {
    let root = profiles_root_dir();
    std::fs::create_dir_all(&root)?;
    let raw = serde_json::to_string_pretty(profiles)?;
    std::fs::write(profiles_meta_file(), raw)?;
    Ok(())
}

/// Deterministic 16-byte profile UUID for Tauri `profile_identifier` (macOS WKWebsiteDataStore / Windows WebView2).
pub fn deterministic_profile_uuid(profile_id: &str) -> [u8; 16] {
    // Simple deterministic FNV-1a 128-bit hash formatted as valid UUID v4-like bytes
    let mut h: u128 = 0x6c62272e07bb0142_62b821756295c58d;
    for b in b"agent-fleet-browser-profile:".iter().chain(profile_id.as_bytes()) {
        h ^= *b as u128;
        h = h.wrapping_mul(0x0000000001000000_000000000000013b);
    }
    let mut bytes = h.to_be_bytes();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    bytes
}

pub fn normalize_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "https://www.google.com".to_string();
    }
    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("about:")
    {
        return trimmed.to_string();
    }
    if trimmed.starts_with("localhost") || trimmed.starts_with("127.0.0.1") {
        return format!("http://{}", trimmed);
    }
    format!("https://{}", trimmed)
}

fn normalize_same_site(raw: Option<&str>) -> Option<&'static str> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "strict" => Some("Strict"),
        "lax" => Some("Lax"),
        "none" | "no_restriction" => Some("None"),
        _ => None,
    }
}

fn to_tauri_cookie(c: &BrowserCookie) -> Option<Cookie<'static>> {
    if c.name.trim().is_empty() {
        return None;
    }
    let mut cookie = Cookie::new(c.name.clone(), c.value.clone());
    let domain = if !c.domain.trim().is_empty() {
        c.domain.trim().to_string()
    } else if let Some(u) = c.url.as_deref().and_then(|s| Url::parse(s).ok()) {
        u.host_str().unwrap_or("").to_string()
    } else {
        return None;
    };
    if domain.is_empty() {
        return None;
    }
    cookie.set_domain(domain);
    cookie.set_path(if c.path.is_empty() {
        "/".to_string()
    } else {
        c.path.clone()
    });
    cookie.set_http_only(c.http_only);
    cookie.set_secure(c.secure);
    Some(cookie)
}

/// Parses Playwright `storageState` JSON, Chrome Cookie-Editor JSON array, or Netscape `cookies.txt`.
pub fn parse_storage_state_json(raw: &str) -> Result<BrowserStorageState> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("导入内容为空"));
    }

    // 1. JSON formats
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: Value = serde_json::from_str(trimmed)
            .context("JSON 格式无效，请粘贴 Cookie-Editor 导出的 JSON 或 Playwright state.json")?;
        if val.is_array() {
            let cookies: Vec<BrowserCookie> = serde_json::from_value(val)
                .context("Cookie 数组格式无法识别")?;
            return Ok(BrowserStorageState {
                cookies,
                origins: vec![],
            });
        }
        if val.is_object() {
            // Supports Playwright { cookies: [...], origins: [...] } or single cookie object
            if val.get("cookies").is_some() || val.get("origins").is_some() {
                let state: BrowserStorageState = serde_json::from_value(val)
                    .context("Playwright storageState 格式无法识别")?;
                return Ok(state);
            }
            if val.get("name").is_some() && val.get("value").is_some() {
                let single: BrowserCookie = serde_json::from_value(val)?;
                return Ok(BrowserStorageState {
                    cookies: vec![single],
                    origins: vec![],
                });
            }
        }
        return Err(anyhow!(
            "不支持的 JSON 结构：需要 Playwright state.json ({{\"cookies\": [...]}}) 或 Cookie-Editor 数组 ([...])"
        ));
    }

    // 2. Netscape cookies.txt (tab-separated: domain, flag, path, secure, expires, name, value)
    let mut cookies = Vec::new();
    for line in trimmed.lines() {
        let l = line.trim();
        if l.is_empty() || (l.starts_with('#') && !l.starts_with("#HttpOnly_")) {
            continue;
        }
        let (http_only, body) = match l.strip_prefix("#HttpOnly_") {
            Some(rest) => (true, rest),
            None => (false, l),
        };
        let parts: Vec<&str> = body.split('\t').collect();
        if parts.len() >= 7 {
            cookies.push(BrowserCookie {
                domain: parts[0].to_string(),
                path: parts[2].to_string(),
                secure: parts[3].eq_ignore_ascii_case("TRUE"),
                expires: parts[4].parse::<f64>().ok(),
                name: parts[5].to_string(),
                value: parts[6].to_string(),
                http_only,
                same_site: None,
                url: None,
            });
        }
    }
    if cookies.is_empty() {
        return Err(anyhow!(
            "无法解析导入内容：请粘贴 Cookie-Editor JSON、Playwright state.json 或 Netscape cookies.txt"
        ));
    }
    Ok(BrowserStorageState {
        cookies,
        origins: Vec::<BrowserOriginStorage>::new(),
    })
}
