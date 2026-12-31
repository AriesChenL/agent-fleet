use crate::cdp;
use crate::config;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use fleet_core::{
    AppConfig, BrowserActionResult, BrowserConsoleEntry, BrowserCookie, BrowserEngine,
    BrowserImportResult, BrowserOriginStorage, BrowserProfile, BrowserRect,
    BrowserSnapshotResult, BrowserStateSummary, BrowserStorageState, BrowserTab,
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

/// Injected into every Native WebView on page load AND lazily injected into Chrome CDP pages.
/// Exposes `window.__fleetBrowser` for compact accessibility/DOM snapshots (`@e1`, `@e2`, ...),
/// React/Vue-safe filling, clicks, scrolling, console ring buffer, and localStorage export/import.
pub const AGENT_BRIDGE_JS: &str = r#"
(function() {
  if (window.__fleetBrowser && window.__fleetBrowser.__v === 2) return true;

  const MAX_LOGS = 200;
  const logs = [];
  const refs = new Map();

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
    try { el.focus(); } catch {}
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((type) => {
      try {
        el.dispatchEvent(new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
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
      rect: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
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

  function fill(target, value) {
    const el = resolveTarget(target);
    if (!el) return { ok: false, error: 'Element not found: ' + target };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    try { el.focus(); } catch {}
    const strVal = String(value == null ? '' : value);
    const tag = el.tagName.toLowerCase();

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

  function typeText(text) {
    const el = document.activeElement;
    if (!el || el === document.body) {
      return { ok: false, error: 'No focused input element. Click or focus an element first.' };
    }
    const str = String(text || '');
    if (el.isContentEditable) {
      document.execCommand('insertText', false, str);
      return { ok: true, url: location.href, title: document.title || '' };
    }
    const current = el.value || '';
    return fill(el.id ? '#' + CSS.escape(el.id) : null, current + str);
  }

  function pressKey(key) {
    const el = document.activeElement || document.body;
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
    __v: 2,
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
"#;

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

        Self {
            app: RwLock::new(None),
            config,
            inner: RwLock::new(BrowserInner {
                open: false,
                engine: BrowserEngine::Native,
                active_tab_id: None,
                active_profile_id,
                use_proxy: false,
                tabs: Vec::new(),
                profiles,
                viewport_rect: BrowserRect::default(),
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
        BrowserStateSummary {
            open: g.open,
            engine: g.engine,
            active_tab_id: g.active_tab_id.clone(),
            active_profile_id: g.active_profile_id.clone(),
            tabs: g.tabs.clone(),
            profiles: g.profiles.clone(),
            cdp_connected: g.chrome.is_some(),
            cdp_port: g.chrome.as_ref().map(|c| c.port),
            cdp_browser_name: g.chrome.as_ref().map(|c| c.browser_name.clone()),
            use_proxy: g.use_proxy,
        }
    }

    fn emit_state(&self) {
        if let Some(app) = self.app.read().clone() {
            let summary = self.get_state();
            let _ = app.emit("fleet://browser-state", summary);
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
        self.emit_state();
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
        let (open, engine, active_id, rect, visible, native_tab_ids) = {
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
                g.viewport_visible,
                ids,
            )
        };

        let can_show =
            open && engine == BrowserEngine::Native && visible && rect.width >= 40.0 && rect.height >= 40.0;

        for tid in native_tab_ids {
            let label = webview_label(&tid);
            if let Some(wv) = app.get_webview(&label) {
                if can_show && active_id.as_deref() == Some(tid.as_str()) {
                    let bounds = Rect {
                        position: LogicalPosition::new(rect.x, rect.y).into(),
                        size: LogicalSize::new(rect.width, rect.height).into(),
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
        let data_dir = profile_data_dir(profile_id).join("webview-data");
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
        let saved_state_path = profile_state_file(profile_id);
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

        // Persist merged state into ~/.agent-fleet/browser-profiles/<pid>/state.json
        let state_path = profile_state_file(&pid);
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
