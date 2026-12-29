const els = {
  statusBadge: document.getElementById('statusBadge'),
  enabledToggle: document.getElementById('enabledToggle'),
  metaLine: document.getElementById('metaLine'),
  errorBanner: document.getElementById('errorBanner'),
  emergencyBtn: document.getElementById('emergencyBtn'),
  wsUrlInput: document.getElementById('wsUrlInput'),
  tokenInput: document.getElementById('tokenInput'),
  toggleTokenBtn: document.getElementById('toggleTokenBtn'),
  allowEvalInput: document.getElementById('allowEvalInput'),
  domainModeInput: document.getElementById('domainModeInput'),
  domainsInput: document.getElementById('domainsInput'),
  saveBtn: document.getElementById('saveBtn'),
  saveMsg: document.getElementById('saveMsg'),
  clearLogsBtn: document.getElementById('clearLogsBtn'),
  activityList: document.getElementById('activityList'),
};

let formPopulated = false;

function sendMsg(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
}

function renderStatus(state) {
  const { wsState, lastError, settings, agentTabId, attachedDebuggerCount, activityLog } = state;

  els.enabledToggle.checked = Boolean(settings.enabled);
  els.metaLine.textContent = `Agent Tab: ${agentTabId ?? 'none'} · Debuggers: ${attachedDebuggerCount}`;

  els.statusBadge.className = 'badge';
  if (wsState === 'connected' && settings.enabled) {
    els.statusBadge.textContent = 'Connected';
    els.statusBadge.classList.add('badge-ok');
  } else if (wsState === 'connected' && !settings.enabled) {
    els.statusBadge.textContent = 'Paused';
    els.statusBadge.classList.add('badge-warn');
  } else if (wsState === 'connecting') {
    els.statusBadge.textContent = 'Connecting...';
    els.statusBadge.classList.add('badge-warn');
  } else {
    els.statusBadge.textContent = 'Disconnected';
    els.statusBadge.classList.add('badge-off');
  }

  if (lastError && wsState !== 'connected') {
    els.errorBanner.textContent = lastError;
    els.errorBanner.classList.remove('hidden');
  } else {
    els.errorBanner.classList.add('hidden');
  }

  if (!formPopulated) {
    els.wsUrlInput.value = settings.wsUrl || '';
    els.tokenInput.value = settings.token || '';
    els.allowEvalInput.checked = Boolean(settings.allowEval);
    els.domainModeInput.value = settings.domainMode || 'blocklist';
    els.domainsInput.value = (settings.domains || []).join('\n');
    formPopulated = true;
  }

  els.activityList.innerHTML = '';
  if (!activityLog || activityLog.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'activity-item';
    empty.textContent = 'No commands executed yet.';
    els.activityList.appendChild(empty);
    return;
  }

  for (const item of activityLog.slice(0, 15)) {
    const li = document.createElement('li');
    li.className = 'activity-item';

    const left = document.createElement('span');
    left.className = item.ok ? 'activity-ok' : 'activity-err';
    left.textContent = item.action;

    const right = document.createElement('span');
    right.className = 'activity-detail';
    right.title = item.detail || '';
    right.textContent = item.detail || new Date(item.at).toLocaleTimeString();

    li.append(left, right);
    els.activityList.appendChild(li);
  }
}

async function refresh() {
  const state = await sendMsg({ type: 'get_ui_state' });
  if (state) renderStatus(state);
}

els.enabledToggle.addEventListener('change', async () => {
  await sendMsg({ type: 'toggle_enabled', enabled: els.enabledToggle.checked });
  await refresh();
});

els.emergencyBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'emergency_pause' });
  await refresh();
});

els.toggleTokenBtn.addEventListener('click', () => {
  const isPassword = els.tokenInput.type === 'password';
  els.tokenInput.type = isPassword ? 'text' : 'password';
  els.toggleTokenBtn.textContent = isPassword ? 'Hide' : 'Show';
});

els.saveBtn.addEventListener('click', async () => {
  const domains = els.domainsInput.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  await sendMsg({
    type: 'save_settings',
    settings: {
      wsUrl: els.wsUrlInput.value.trim(),
      token: els.tokenInput.value.trim(),
      allowEval: els.allowEvalInput.checked,
      domainMode: els.domainModeInput.value,
      domains,
    },
  });

  els.saveMsg.textContent = 'Saved!';
  setTimeout(() => {
    els.saveMsg.textContent = '';
  }, 2000);
  await refresh();
});

els.clearLogsBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'clear_logs' });
  await refresh();
});

refresh();
setInterval(refresh, 1500);
