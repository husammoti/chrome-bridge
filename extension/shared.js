export const DEFAULT_SETTINGS = {
  wsUrl: 'ws://127.0.0.1:9333/ws',
  token: '',
  enabled: true,
  allowEval: false,
  domainMode: 'blocklist',
  domains: [],
};

export async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
}

export async function saveSettings(partial) {
  const next = { ...(await getSettings()), ...partial };
  await chrome.storage.local.set({ settings: next });
  return next;
}

const RESTRICTED_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'devtools:',
  'edge:',
  'view-source:',
  'chrome-search:',
]);

function matchesDomainPattern(hostname, rawPattern) {
  const pattern = String(rawPattern || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!pattern) return false;
  const host = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2).replace(/\.+$/, '');
    if (!base) return false;
    return host === base || host.endsWith(`.${base}`);
  }
  return host === pattern;
}

export function checkUrlPolicy(rawUrl, settings, { allowBlank = false } = {}) {
  if (!rawUrl) {
    return { allowed: false, reason: 'Empty URL' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `Invalid URL: ${rawUrl}` };
  }

  if (parsed.protocol === 'about:' && allowBlank && parsed.href === 'about:blank') {
    return { allowed: true };
  }

  if (RESTRICTED_PROTOCOLS.has(parsed.protocol) || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return {
      allowed: false,
      reason: `Browser internal or unsupported URL protocol blocked (${parsed.protocol})`,
    };
  }

  const domains = Array.isArray(settings.domains) ? settings.domains.filter(Boolean) : [];
  const matched = domains.some((pattern) => matchesDomainPattern(parsed.hostname, pattern));

  if (settings.domainMode === 'allowlist') {
    if (!matched) {
      return {
        allowed: false,
        reason: `Domain '${parsed.hostname}' is not in the extension Allowlist`,
      };
    }
  } else if (matched) {
    return {
      allowed: false,
      reason: `Domain '${parsed.hostname}' is blocked by the extension Blocklist`,
    };
  }

  return { allowed: true };
}
