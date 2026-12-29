import crypto from 'node:crypto';

const MAX_LOG_ENTRIES = 40;

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || b.length === 0) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class ChromeBridge {
  constructor(token, defaultTimeoutMs = 30000) {
    if (typeof token !== 'string' || token.length < 32) {
      throw new Error('ChromeBridge requires an auth token of at least 32 characters.');
    }
    this.token = token;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.ws = null;
    this.isAlive = false;
    this.pending = new Map();
    this.recentLogs = [];
    this.state = {
      connected: false,
      connectedAt: null,
      lastSeenAt: null,
      remoteAddress: null,
      extensionVersion: null,
      enabled: false,
      allowEval: false,
      domainMode: 'blocklist',
      domains: [],
      agentTabId: null,
    };
  }

  verifyToken(candidate) {
    return timingSafeEqualStr(candidate || '', this.token);
  }

  addLog(event, detail = '') {
    this.recentLogs.unshift({
      at: new Date().toISOString(),
      event,
      detail: String(detail).slice(0, 200),
    });
    if (this.recentLogs.length > MAX_LOG_ENTRIES) {
      this.recentLogs.length = MAX_LOG_ENTRIES;
    }
  }

  attachSocket(ws, remoteAddress) {
    if (this.ws && this.ws.readyState === this.ws.OPEN) {
      this.addLog('replace_connection', `Replacing previous socket from ${this.state.remoteAddress}`);
      try {
        this.ws.close(4001, 'Replaced by newer extension connection');
      } catch {}
    }

    this.rejectAllPending('Chrome extension reconnected');
    this.ws = ws;
    this.isAlive = true;
    this.state.connected = true;
    this.state.connectedAt = new Date().toISOString();
    this.state.lastSeenAt = this.state.connectedAt;
    this.state.remoteAddress = remoteAddress || 'unknown';
    this.addLog('connected', this.state.remoteAddress);

    ws.on('pong', () => {
      this.isAlive = true;
      this.state.lastSeenAt = new Date().toISOString();
    });

    ws.on('message', (raw) => {
      this.isAlive = true;
      this.state.lastSeenAt = new Date().toISOString();
      this.handleMessage(raw);
    });

    ws.on('close', (code, reason) => {
      if (this.ws === ws) {
        this.ws = null;
        this.state.connected = false;
        this.rejectAllPending(`Chrome extension disconnected (${code})`);
        this.addLog('disconnected', `code=${code} reason=${reason?.toString() || ''}`);
      }
    });

    ws.on('error', (err) => {
      this.addLog('ws_error', err.message);
    });
  }

  heartbeat() {
    if (!this.ws) return;
    if (!this.isAlive) {
      this.addLog('heartbeat_timeout', 'Terminating stale Chrome extension socket');
      try {
        this.ws.terminate();
      } catch {}
      return;
    }
    this.isAlive = false;
    try {
      this.ws.ping();
    } catch {}
  }

  handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      this.addLog('invalid_json', 'Ignored malformed JSON message from extension');
      return;
    }

    if (msg.type === 'hello' || msg.type === 'state') {
      Object.assign(this.state, {
        extensionVersion: msg.version ?? this.state.extensionVersion,
        enabled: msg.enabled ?? this.state.enabled,
        allowEval: msg.allowEval ?? this.state.allowEval,
        domainMode: msg.domainMode ?? this.state.domainMode,
        domains: Array.isArray(msg.domains) ? msg.domains : this.state.domains,
        agentTabId: msg.agentTabId !== undefined ? msg.agentTabId : this.state.agentTabId,
      });
      return;
    }

    if (msg.type === 'ping') {
      this.sendRaw({ type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'response' && msg.id) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);

      if (msg.agentTabId !== undefined) {
        this.state.agentTabId = msg.agentTabId;
      }

      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Extension command failed'));
      }
    }
  }

  sendRaw(payload) {
    if (!this.ws || this.ws.readyState !== this.ws.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  rejectAllPending(reason) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  async command(action, params = {}, timeoutMs = this.defaultTimeoutMs) {
    if (!this.ws || this.ws.readyState !== this.ws.OPEN) {
      throw new Error(
        'Chrome extension is not connected. Open Chrome, click the Chrome Bridge extension, and verify the WebSocket URL and token.'
      );
    }

    const id = crypto.randomUUID();
    this.addLog('command', `${action}`);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Command '${action}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      const sent = this.sendRaw({
        type: 'command',
        id,
        action,
        params,
      });

      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('Failed to send command: WebSocket is not open'));
      }
    });
  }

  getStatus() {
    return {
      ...this.state,
      pendingCommands: this.pending.size,
      recentLogs: this.recentLogs.slice(0, 15),
    };
  }
}
