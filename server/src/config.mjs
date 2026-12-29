import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MIN_TOKEN_LENGTH = 32;
const DEFAULT_TOKEN_PATH = path.join(os.homedir(), '.config', 'chrome-bridge', 'token');
const TOKEN_PATH = process.env.CHROME_BRIDGE_TOKEN_FILE?.trim() || DEFAULT_TOKEN_PATH;

function loadToken() {
  const envToken = process.env.CHROME_BRIDGE_TOKEN?.trim();
  if (envToken) {
    if (envToken.length < MIN_TOKEN_LENGTH) {
      throw new Error(
        `CHROME_BRIDGE_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters long.`
      );
    }
    return { value: envToken, source: 'env (CHROME_BRIDGE_TOKEN)' };
  }

  if (fs.existsSync(TOKEN_PATH)) {
    const fileToken = fs.readFileSync(TOKEN_PATH, 'utf8').trim();
    if (fileToken.length < MIN_TOKEN_LENGTH) {
      throw new Error(
        `Token in ${TOKEN_PATH} must be at least ${MIN_TOKEN_LENGTH} characters long.`
      );
    }
    return { value: fileToken, source: `file (${TOKEN_PATH})` };
  }

  throw new Error(
    [
      'No auth token configured for Chrome Bridge.',
      'Set CHROME_BRIDGE_TOKEN or create a token file with at least 32 characters:',
      `  mkdir -p "${path.dirname(TOKEN_PATH)}"`,
      `  openssl rand -hex 32 > "${TOKEN_PATH}" && chmod 600 "${TOKEN_PATH}"`,
    ].join('\n')
  );
}

const tokenInfo = loadToken();

export const CONFIG = {
  wsHost: process.env.WS_HOST || '127.0.0.1',
  wsPort: Number(process.env.WS_PORT || 9333),
  mcpHost: process.env.MCP_HOST || '127.0.0.1',
  mcpPort: Number(process.env.MCP_PORT || 9334),
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 30000),
  tokenSource: tokenInfo.source,
  token: tokenInfo.value,
};
