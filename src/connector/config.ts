import { delimiter, isAbsolute } from 'node:path';
import { normalizeAuthDeviceId } from '../shared/auth.js';
import { normalizeBridgeUrl } from '../shared/protocol.js';
import type { SharedAppServerConfig } from './shared-app-server-controls.js';
import type { ApiCostsConfig } from './api-costs.js';

export type ConnectorConfig = {
  token: string;
  url: string;
  deviceId: string;
  deviceLabel: string;
  mode: 'desktop' | 'headless';
  codexBin: string;
  allowedRoots: string[];
  networkAccess: boolean;
  allowFullAccess: boolean;
  allowAnyFileDownload: boolean;
  allowDesktopProjects: boolean;
  sharedAppServer?: SharedAppServerConfig;
  apiCosts?: ApiCostsConfig;
};

export function loadConnectorConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workingDirectory = process.cwd(),
  platform = process.platform,
): ConnectorConfig {
  const token = String(environment.BRIDGE_CONNECTOR_TOKEN || '');
  if (token.length < 32) {
    throw new Error('BRIDGE_CONNECTOR_TOKEN must contain at least 32 characters');
  }

  const configuredAllowedRoots = String(environment.CODEX_ALLOWED_ROOTS || '')
    .split(delimiter)
    .map((value) => value.trim())
    .filter(Boolean);

  const deviceId = normalizeAuthDeviceId(environment.BRIDGE_DEVICE_ID);
  const deviceLabel = String(environment.BRIDGE_DEVICE_LABEL || deviceId)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 80) || deviceId;
  const configuredMode = String(environment.CODEX_CONNECTOR_MODE || '').trim().toLowerCase();
  if (configuredMode && configuredMode !== 'desktop' && configuredMode !== 'headless') {
    throw new Error('CODEX_CONNECTOR_MODE must be desktop or headless');
  }
  const sharedUrl = environment.CODEX_SHARED_APP_SERVER_URL?.trim();
  const sharedTokenFile = environment.CODEX_SHARED_APP_SERVER_TOKEN_FILE?.trim();
  const sharedThreadId = environment.CODEX_SHARED_APP_SERVER_THREAD_ID?.trim();
  let sharedAppServer: SharedAppServerConfig | undefined;
  if (sharedUrl || sharedTokenFile || sharedThreadId) {
    const url = new URL(normalizeBridgeUrl(sharedUrl));
    if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !sharedTokenFile || !isAbsolute(sharedTokenFile)) {
      throw new Error('Configure a loopback CODEX_SHARED_APP_SERVER_URL and an absolute CODEX_SHARED_APP_SERVER_TOKEN_FILE');
    }
    if (sharedThreadId && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sharedThreadId)) {
      throw new Error('CODEX_SHARED_APP_SERVER_THREAD_ID must be a saved Codex thread UUID');
    }
    sharedAppServer = { url: url.href, tokenFile: sharedTokenFile, managedThreadId: sharedThreadId || undefined };
  }
  const apiCostsKeyFile = environment.CODEX_API_COSTS_ADMIN_KEY_FILE?.trim();
  const apiCostsProject = environment.CODEX_API_COSTS_PROJECT_ID?.trim();
  if (apiCostsKeyFile && !isAbsolute(apiCostsKeyFile)) throw new Error('CODEX_API_COSTS_ADMIN_KEY_FILE must be an absolute path');
  if (apiCostsProject && (!apiCostsKeyFile || !/^proj_[a-zA-Z0-9_-]{1,120}$/.test(apiCostsProject))) {
    throw new Error('CODEX_API_COSTS_PROJECT_ID must be an OpenAI API project ID and requires an admin key file');
  }

  return {
    token,
    url: normalizeBridgeUrl(environment.BRIDGE_URL || 'ws://127.0.0.1:3300/ws'),
    deviceId,
    deviceLabel,
    mode: configuredMode === 'desktop' || configuredMode === 'headless'
      ? configuredMode : platform === 'win32' ? 'desktop' : 'headless',
    codexBin: String(environment.CODEX_BIN || 'codex').trim() || 'codex',
    allowedRoots: configuredAllowedRoots.length ? configuredAllowedRoots : [workingDirectory],
    networkAccess: environment.CODEX_NETWORK_ACCESS === '1',
    allowFullAccess: environment.CODEX_ALLOW_FULL_ACCESS === '1',
    allowAnyFileDownload: environment.CODEX_ALLOW_ANY_FILE_DOWNLOAD === '1',
    allowDesktopProjects: environment.CODEX_ALLOW_DESKTOP_PROJECTS === '1',
    ...(sharedAppServer ? { sharedAppServer } : {}),
    ...(apiCostsKeyFile ? { apiCosts: { keyFile: apiCostsKeyFile, projectId: apiCostsProject || undefined } } : {}),
  };
}
