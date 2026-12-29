import { runPageAction } from './page-actions.js';
import { checkUrlPolicy, getSettings, saveSettings } from './shared.js';

const EXTENSION_VERSION = chrome.runtime.getManifest().version;
const MAX_ACTIVITY = 25;
const TAB_GROUP_TITLE = 'Chrome Bridge';

let ws = null;
let wsState = 'disconnected'; // 'disconnected' | 'connecting' | 'connected'
let lastError = '';
let reconnectTimer = null;
let reconnectDelayMs = 1500;
let pingTimer = null;
let agentTabId = null;
const attachedDebuggers = new Set();

const KEY_CODES = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  Space: 32,
  ' ': 32,
};

async function logActivity(action, detail, ok = true) {
  const { activityLog = [] } = await chrome.storage.local.get('activityLog');
  activityLog.unshift({
    at: new Date().toISOString(),
    action,
    detail: String(detail || '').slice(0, 120),
    ok,
  });
  if (activityLog.length > MAX_ACTIVITY) activityLog.length = MAX_ACTIVITY;
  await chrome.storage.local.set({ activityLog });
}

async function updateBadge() {
  const settings = await getSettings();
  if (wsState !== 'connected') {
    await chrome.action.setBadgeText({ text: settings.token ? 'OFF' : 'KEY' });
    await chrome.action.setBadgeBackgroundColor({ color: settings.token ? '#ef4444' : '#f59e0b' });
    return;
  }
  if (!settings.enabled) {
    await chrome.action.setBadgeText({ text: 'PAUSE' });
    await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
    return;
  }
  await chrome.action.setBadgeText({ text: 'ON' });
  await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

async function sendStateUpdate() {
  const settings = await getSettings();
  sendWs({
    type: 'state',
    version: EXTENSION_VERSION,
    enabled: settings.enabled,
    allowEval: settings.allowEval,
    domainMode: settings.domainMode,
    domains: settings.domains,
    agentTabId,
  });
}

function clearTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 1.6, 15000);
}

async function connectWebSocket(forceReconnect = false) {
  if (forceReconnect && ws) {
    try {
      ws.close(1000, 'Reconnecting with updated settings');
    } catch {}
    ws = null;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const settings = await getSettings();
  if (!settings.wsUrl || !settings.token) {
    wsState = 'disconnected';
    lastError = settings.token ? 'Missing WebSocket URL' : 'Paste the Auth Token from your Chrome Bridge server';
    await updateBadge();
    return;
  }

  let wsEndpoint;
  try {
    const parsed = new URL(settings.wsUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      throw new Error('URL must start with ws:// or wss://');
    }
    parsed.searchParams.set('token', settings.token);
    wsEndpoint = parsed.toString();
  } catch (err) {
    wsState = 'disconnected';
    lastError = `Invalid WebSocket URL: ${err.message}`;
    await updateBadge();
    return;
  }

  clearTimers();
  wsState = 'connecting';
  lastError = '';
  await updateBadge();

  try {
    const socket = new WebSocket(wsEndpoint);
    ws = socket;

    socket.addEventListener('open', async () => {
      if (ws !== socket) return;
      wsState = 'connected';
      lastError = '';
      reconnectDelayMs = 1500;
      await updateBadge();

      const latest = await getSettings();
      sendWs({
        type: 'hello',
        version: EXTENSION_VERSION,
        enabled: latest.enabled,
        allowEval: latest.allowEval,
        domainMode: latest.domainMode,
        domains: latest.domains,
        agentTabId,
      });

      pingTimer = setInterval(() => {
        sendWs({ type: 'ping', ts: Date.now() });
      }, 20000);
    });

    socket.addEventListener('message', async (event) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'pong') return;
      if (msg.type === 'command' && msg.id && msg.action) {
        try {
          const result = await handleCommand(msg.action, msg.params || {});
          await logActivity(msg.action, summarizeParams(msg.params), true);
          sendWs({ type: 'response', id: msg.id, ok: true, result, agentTabId });
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          await logActivity(msg.action, errorMessage, false);
          sendWs({ type: 'response', id: msg.id, ok: false, error: errorMessage, agentTabId });
        }
      }
    });

    socket.addEventListener('close', async (event) => {
      if (ws !== socket) return;
      ws = null;
      wsState = 'disconnected';
      clearTimers();
      if (event.code !== 1000) {
        lastError = event.reason || `Disconnected (code ${event.code})`;
      }
      await updateBadge();
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      if (ws !== socket) return;
      lastError = 'WebSocket connection failed (check bridge server URL and network)';
    });
  } catch (err) {
    wsState = 'disconnected';
    lastError = err instanceof Error ? err.message : String(err);
    await updateBadge();
    scheduleReconnect();
  }
}

function summarizeParams(params = {}) {
  return params.url || params.ref || params.selector || params.key || (params.tabId ? `tab ${params.tabId}` : '');
}

async function ensureAgentGroup(tab) {
  try {
    const groups = await chrome.tabGroups.query({ windowId: tab.windowId, title: TAB_GROUP_TITLE });
    if (groups.length > 0) {
      await chrome.tabs.group({ groupId: groups[0].id, tabIds: [tab.id] });
    } else {
      const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
      await chrome.tabGroups.update(groupId, { title: TAB_GROUP_TITLE, color: 'cyan' });
    }
  } catch {}
}

async function resolveTab(tabId, { createIfMissing = false, url = 'about:blank', active = false } = {}) {
  if (tabId !== undefined && tabId !== null) {
    return await chrome.tabs.get(tabId);
  }
  if (agentTabId !== null) {
    try {
      return await chrome.tabs.get(agentTabId);
    } catch {
      agentTabId = null;
    }
  }
  if (createIfMissing) {
    const created = await chrome.tabs.create({ url, active });
    agentTabId = created.id;
    await ensureAgentGroup(created);
    return created;
  }
  throw new Error('No agent tab is open yet. Call chrome_open_tab, chrome_navigate, or pass a specific tabId from chrome_list_tabs.');
}

async function waitForTabLoad(tabId, waitUntil = 'load', timeoutMs = 20000) {
  if (waitUntil === 'none') return;
  const current = await chrome.tabs.get(tabId);
  if (current.status === 'complete') return;

  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }, timeoutMs);

    function onUpdated(updatedId, info) {
      if (updatedId !== tabId) return;
      if (info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function execInTab(tabId, action, params = {}) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    func: runPageAction,
    args: [action, params],
  });
  const first = results?.[0];
  if (!first) {
    throw new Error('Script execution returned no result');
  }
  return first.result;
}

async function ensureDebugger(tabId) {
  if (attachedDebuggers.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, '1.3');
  attachedDebuggers.add(tabId);
}

async function sendCdp(tabId, method, params = {}) {
  await ensureDebugger(tabId);
  return await chrome.debugger.sendCommand({ tabId }, method, params);
}

async function detachDebugger(tabId) {
  if (!attachedDebuggers.has(tabId)) return false;
  try {
    await chrome.debugger.detach({ tabId });
  } catch {}
  attachedDebuggers.delete(tabId);
  return true;
}

async function detachAllDebuggers() {
  const ids = Array.from(attachedDebuggers);
  await Promise.all(ids.map((id) => detachDebugger(id)));
}

function getModifierMask(params = {}) {
  return (
    (params.alt ? 1 : 0) |
    (params.ctrl ? 2 : 0) |
    (params.meta ? 4 : 0) |
    (params.shift ? 8 : 0)
  );
}

async function dispatchCdpKey(tabId, key, modifiers = 0) {
  let code;
  if (/^[a-zA-Z]$/.test(key)) {
    code = `Key${key.toUpperCase()}`;
  } else if (/^[0-9]$/.test(key)) {
    code = `Digit${key}`;
  } else if (key.length > 1) {
    code = key;
  }
  const vk = KEY_CODES[key] ?? (/^[a-zA-Z0-9]$/.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
  const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;

  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    ...(code ? { code } : {}),
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
    ...(text ? { text, unmodifiedText: text } : {}),
  });
  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    ...(code ? { code } : {}),
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
}

async function handleCommand(action, params) {
  const settings = await getSettings();
  if (!settings.enabled) {
    throw new Error('AI control is currently paused in the Chrome Bridge popup.');
  }

  if (action === 'list_tabs') {
    const queryOpts = params.windowId ? { windowId: params.windowId } : {};
    const tabs = await chrome.tabs.query(queryOpts);
    let mapped = tabs.map((t) => {
      const allowed = checkUrlPolicy(t.url, settings, { allowBlank: true }).allowed;
      return {
        tabId: t.id,
        windowId: t.windowId,
        title: allowed ? (t.title || '') : '[blocked by policy]',
        url: allowed ? (t.url || '') : '[restricted]',
        active: Boolean(t.active),
        groupId: t.groupId,
        isAgentTab: t.id === agentTabId,
        status: t.status,
      };
    });
    if (params.query) {
      const q = String(params.query).toLowerCase();
      mapped = mapped.filter(
        (t) => t.title.toLowerCase().includes(q) || t.url.toLowerCase().includes(q)
      );
    }
    return mapped;
  }

  if (action === 'open_tab') {
    const url = params.url || 'about:blank';
    const policy = checkUrlPolicy(url, settings, { allowBlank: true });
    if (!policy.allowed) throw new Error(policy.reason);

    const created = await chrome.tabs.create({
      url,
      active: Boolean(params.active),
      ...(params.windowId ? { windowId: params.windowId } : {}),
    });
    if (params.useAsAgentTab !== false) {
      agentTabId = created.id;
    }
    if (params.group !== false) {
      await ensureAgentGroup(created);
    }
    if (url !== 'about:blank') {
      await waitForTabLoad(created.id, 'load');
    }
    const fresh = await chrome.tabs.get(created.id);
    return { tabId: fresh.id, windowId: fresh.windowId, url: fresh.url, title: fresh.title };
  }

  if (action === 'close_tab') {
    const target = await chrome.tabs.get(params.tabId);
    const policy = checkUrlPolicy(target.url, settings, { allowBlank: true });
    if (!policy.allowed) throw new Error(policy.reason);
    await detachDebugger(params.tabId);
    await chrome.tabs.remove(params.tabId);
    if (agentTabId === params.tabId) agentTabId = null;
    return { closed: true, tabId: params.tabId };
  }

  if (action === 'focus_tab') {
    const target = await chrome.tabs.get(params.tabId);
    const policy = checkUrlPolicy(target.url, settings, { allowBlank: true });
    if (!policy.allowed) throw new Error(policy.reason);
    const tab = await chrome.tabs.update(params.tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    agentTabId = tab.id;
    return { focused: true, tabId: tab.id, windowId: tab.windowId, url: tab.url };
  }

  if (action === 'detach_debugger') {
    if (params.all) {
      await detachAllDebuggers();
      return { detachedAll: true };
    }
    const tab = await resolveTab(params.tabId);
    const detached = await detachDebugger(tab.id);
    return { tabId: tab.id, detached };
  }

  if (action === 'navigate') {
    const policy = checkUrlPolicy(params.url, settings);
    if (!policy.allowed) throw new Error(policy.reason);

    let tab;
    if (params.tabId || agentTabId !== null) {
      tab = await resolveTab(params.tabId, { createIfMissing: true, url: params.url, active: Boolean(params.active) });
      const existingUrl = tab.url || tab.pendingUrl;
      if (existingUrl) {
        const existingPolicy = checkUrlPolicy(existingUrl, settings, { allowBlank: true });
        if (!existingPolicy.allowed) throw new Error(existingPolicy.reason);
      }
      if (tab.url !== params.url) {
        await chrome.tabs.update(tab.id, { url: params.url, ...(params.active ? { active: true } : {}) });
      }
    } else {
      tab = await resolveTab(undefined, { createIfMissing: true, url: params.url, active: Boolean(params.active) });
    }

    agentTabId = tab.id;
    await waitForTabLoad(tab.id, params.waitUntil || 'load');
    const updated = await chrome.tabs.get(tab.id);
    const resultPolicy = checkUrlPolicy(updated.url || updated.pendingUrl, settings, {
      allowBlank: params.waitUntil === 'none',
    });
    if (!resultPolicy.allowed) throw new Error(resultPolicy.reason);
    return { tabId: updated.id, url: updated.url, title: updated.title };
  }

  if (action === 'go_back') {
    const tab = await resolveTab(params.tabId);
    const prePolicy = checkUrlPolicy(tab.url, settings, { allowBlank: true });
    if (!prePolicy.allowed) throw new Error(prePolicy.reason);
    await chrome.tabs.goBack(tab.id);
    await waitForTabLoad(tab.id, 'load');
    const updated = await chrome.tabs.get(tab.id);
    const postPolicy = checkUrlPolicy(updated.url, settings, { allowBlank: true });
    if (!postPolicy.allowed) throw new Error(postPolicy.reason);
    return { tabId: updated.id, url: updated.url, title: updated.title };
  }

  if (action === 'reload') {
    const tab = await resolveTab(params.tabId);
    const prePolicy = checkUrlPolicy(tab.url, settings, { allowBlank: true });
    if (!prePolicy.allowed) throw new Error(prePolicy.reason);
    await chrome.tabs.reload(tab.id, { bypassCache: Boolean(params.bypassCache) });
    await waitForTabLoad(tab.id, 'load');
    const updated = await chrome.tabs.get(tab.id);
    const postPolicy = checkUrlPolicy(updated.url, settings, { allowBlank: true });
    if (!postPolicy.allowed) throw new Error(postPolicy.reason);
    return { tabId: updated.id, url: updated.url, title: updated.title };
  }

  // All remaining actions inspect or interact with the resolved tab's page
  const tab = await resolveTab(params.tabId);
  const urlPolicy = checkUrlPolicy(tab.url, settings);
  if (!urlPolicy.allowed) throw new Error(urlPolicy.reason);
  agentTabId = tab.id;

  if (action === 'screenshot') {
    const format = params.format === 'jpeg' ? 'jpeg' : 'png';
    const mode = params.mode || 'auto';
    const canCaptureVisible = mode === 'visible' || (mode === 'auto' && tab.active && !params.fullPage);

    if (canCaptureVisible) {
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format });
        const base64 = dataUrl.split(',')[1];
        return {
          tabId: tab.id,
          url: tab.url,
          title: tab.title,
          method: 'captureVisibleTab',
          mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
          data: base64,
        };
      } catch (err) {
        if (mode === 'visible') throw err;
        // Fallback to CDP background screenshot if window isn't focused/visible
      }
    }

    const shot = await sendCdp(tab.id, 'Page.captureScreenshot', {
      format,
      ...(params.fullPage ? { captureBeyondViewport: true } : {}),
    });
    return {
      tabId: tab.id,
      url: tab.url,
      title: tab.title,
      method: 'cdp',
      mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
      data: shot.data,
    };
  }

  if (action === 'eval') {
    if (!settings.allowEval) {
      throw new Error('JavaScript evaluation is disabled in the extension popup.');
    }
    const expression = `(async () => {\n${params.code}\n})()`;
    let evalResult;
    if (params.world === 'ISOLATED') {
      const worldInfo = await sendCdp(tab.id, 'Page.createIsolatedWorld', {
        frameId: (await sendCdp(tab.id, 'Page.getFrameTree')).frameTree.frame.id,
        worldName: 'ChromeBridgeIsolated',
      });
      evalResult = await sendCdp(tab.id, 'Runtime.evaluate', {
        expression,
        contextId: worldInfo.executionContextId,
        awaitPromise: true,
        returnByValue: true,
      });
    } else {
      evalResult = await sendCdp(tab.id, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
    }

    if (evalResult.exceptionDetails) {
      const desc =
        evalResult.exceptionDetails.exception?.description ||
        evalResult.exceptionDetails.text ||
        'JavaScript evaluation failed';
      throw new Error(desc);
    }
    return {
      tabId: tab.id,
      value: evalResult.result?.value ?? null,
      type: evalResult.result?.type,
    };
  }

  if (action === 'click' && params.trusted) {
    let cx = params.x;
    let cy = params.y;
    if (params.ref || params.selector) {
      const pos = await execInTab(tab.id, 'get_center', { ...params, label: 'click' });
      cx = pos.cx;
      cy = pos.cy;
    }
    if (typeof cx !== 'number' || typeof cy !== 'number') {
      throw new Error('Provide ref, selector, or (x, y)');
    }
    const btn = params.button || 'left';
    const clickCount = Number(params.clickCount || 1);
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: cx,
      y: cy,
      button: btn,
      clickCount,
    });
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: cx,
      y: cy,
      button: btn,
      clickCount,
    });
    return { clicked: true, trusted: true, x: Math.round(cx), y: Math.round(cy) };
  }

  if (action === 'type' && params.trusted) {
    const pos = await execInTab(tab.id, 'get_center', { ...params, label: 'type' });
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pos.cx,
      y: pos.cy,
      button: 'left',
      clickCount: 1,
    });
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pos.cx,
      y: pos.cy,
      button: 'left',
      clickCount: 1,
    });
    if (params.clear !== false) {
      await dispatchCdpKey(tab.id, 'a', 2); // Ctrl+A
      await dispatchCdpKey(tab.id, 'Backspace', 0);
    }
    await sendCdp(tab.id, 'Input.insertText', { text: String(params.text ?? '') });
    if (params.pressEnter) {
      await dispatchCdpKey(tab.id, 'Enter', 0);
    }
    return { typed: true, trusted: true, length: String(params.text ?? '').length };
  }

  if (action === 'press_key') {
    if (params.trusted !== false) {
      await dispatchCdpKey(tab.id, params.key, getModifierMask(params));
      return { pressed: params.key, trusted: true };
    }
    return await execInTab(tab.id, 'press_key_dom', params);
  }

  // Standard background-friendly DOM actions via chrome.scripting.executeScript
  return await execInTab(tab.id, action, params);
}

// Cleanup debugger tracking on tab close or user banner dismiss
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId) attachedDebuggers.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedDebuggers.delete(tabId);
  if (agentTabId === tabId) agentTabId = null;
});

// Alarms keep MV3 service worker resilient across sleep / network blips
chrome.alarms.create('cb-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'cb-keepalive') {
    connectWebSocket();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === 'get_ui_state') {
      const settings = await getSettings();
      const { activityLog = [] } = await chrome.storage.local.get('activityLog');
      sendResponse({
        wsState,
        lastError,
        settings,
        agentTabId,
        attachedDebuggerCount: attachedDebuggers.size,
        activityLog,
      });
      return;
    }

    if (msg.type === 'save_settings') {
      const prev = await getSettings();
      const next = await saveSettings(msg.settings);
      const connectionChanged = prev.wsUrl !== next.wsUrl || prev.token !== next.token;
      if (connectionChanged) {
        await connectWebSocket(true);
      } else {
        await updateBadge();
        await sendStateUpdate();
      }
      sendResponse({ ok: true, settings: next, wsState });
      return;
    }

    if (msg.type === 'toggle_enabled') {
      const next = await saveSettings({ enabled: Boolean(msg.enabled) });
      await updateBadge();
      await sendStateUpdate();
      sendResponse({ ok: true, enabled: next.enabled });
      return;
    }

    if (msg.type === 'emergency_pause') {
      await saveSettings({ enabled: false });
      await detachAllDebuggers();
      await updateBadge();
      await sendStateUpdate();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'clear_logs') {
      await chrome.storage.local.set({ activityLog: [] });
      sendResponse({ ok: true });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  connectWebSocket();
});

chrome.runtime.onStartup.addListener(() => {
  connectWebSocket();
});

connectWebSocket();
