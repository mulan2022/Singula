import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { claudeRuntime } from '@botiverse/oar/runtimes/claude';
import { resolveAntigravityCommand } from './antigravity-history.js';
import { runCodexAppServer } from './codex-history.js';

const exec = promisify(execFile);
export const SUBSCRIPTION_AGENTS = ['codex', 'kimi', 'claude', 'antigravity'];

const resetTime = (value) => {
  const time = typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time > 0 && time < 8.64e15 ? time : undefined;
};

function quotaWindow(minutes, usedPercent, resetsAt, group) {
  if (!Number.isSafeInteger(minutes) || minutes <= 0 || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) {
    return [];
  }
  return [{ minutes, remainingPercent: 100 - usedPercent, resetsAt: resetTime(resetsAt), group }];
}

export function codexQuotaWindows(result) {
  const buckets = Object.values(result?.rateLimitsByLimitId ?? {});
  if (!buckets.some((item) => item?.limitId === result?.rateLimits?.limitId)) buckets.unshift(result?.rateLimits);
  return buckets.flatMap((bucket) => [bucket?.primary, bucket?.secondary].flatMap((window) => quotaWindow(
    window?.windowDurationMins, window?.usedPercent, window?.resetsAt,
    typeof bucket?.limitName === 'string' ? bucket.limitName.slice(0, 80) : undefined,
  )));
}

export function kimiQuotaWindows(result) {
  const usages = result?.code === 0 ? result.data?.quota?.usages : undefined;
  return [[300, usages?.limit5h], [10080, usages?.limit7d]].flatMap(([minutes, window]) => quotaWindow(
    minutes, typeof window?.usedRatio === 'number' ? window.usedRatio * 100 : NaN, window?.resetAt,
  ));
}

async function readKimiQuotas() {
  const executable = process.platform === 'win32' ? 'kimi.exe' : 'kimi';
  const child = spawn(executable, ['web', '--json', '--port', '0'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let timer;
  try {
    const info = await new Promise((resolve, reject) => {
      let received = '';
      timer = setTimeout(() => reject(new Error('Kimi quota server did not start.')), 10_000);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Kimi quota server exited.')));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (part) => {
        received += part;
        if (received.length > 16_384) {
          reject(new Error('Kimi quota server returned an invalid response.'));
          return;
        }
        const end = received.indexOf('\n');
        if (end < 0) return;
        child.stdout.removeAllListeners('data');
        child.stdout.resume();
        try { resolve(JSON.parse(received.slice(0, end))); } catch { reject(new Error('Kimi quota server returned an invalid response.')); }
      });
    });
    const origin = new URL(info.origin);
    if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port ||
      origin.username || origin.password || typeof info.token !== 'string' || !info.token) {
      throw new Error('Kimi quota server returned an invalid local connection.');
    }
    const response = await fetch(new URL('/api/v1/oauth/usage', origin.origin), {
      headers: { Authorization: `Bearer ${info.token}` }, redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error('Kimi quota data is unavailable.');
    return kimiQuotaWindows(await response.json());
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

async function antigravityEnvironment() {
  const env = process.env;
  if (process.platform !== 'win32' || env.HTTPS_PROXY || env.https_proxy) return env;
  // Agy's Go HTTP client uses environment proxy settings. Honor an enabled
  // Windows system proxy for this subprocess when no explicit override exists.
  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const { stdout } = await exec('reg.exe', ['query', key], { timeout: 2500, maxBuffer: 32_768, windowsHide: true });
    if (!/^\s*ProxyEnable\s+REG_DWORD\s+0x1\s*$/imu.test(stdout)) return env;
    const setting = /^\s*ProxyServer\s+REG_SZ\s+(\S+)/imu.exec(stdout)?.[1];
    if (!setting) return env;
    const address = setting.includes('=') ? /(?:^|;)https=([^;]+)/iu.exec(setting)?.[1] : setting;
    if (!address) return env;
    const proxy = new URL(address.includes('://') ? address : `http://${address}`);
    if (!['http:', 'https:'].includes(proxy.protocol) || proxy.username || proxy.password ||
      proxy.pathname !== '/' || proxy.search || proxy.hash) return env;
    return { ...env, HTTPS_PROXY: proxy.origin, HTTP_PROXY: env.HTTP_PROXY || env.http_proxy || proxy.origin };
  } catch {
    return env;
  }
}

// Slash commands in the official headless CLI are handled before model invocation.
async function readAntigravityQuotas() {
  const { stdout } = await exec(resolveAntigravityCommand(), [
    '--print', '/usage', '--output-format', 'json', '--print-timeout', '35s',
    '--settings', JSON.stringify({ disableSlashCommands: false }),
  ], { timeout: 45_000, maxBuffer: 65_536, windowsHide: true, env: await antigravityEnvironment() });
  return antigravityQuotaWindows(JSON.parse(stdout));
}

export function antigravityQuotaWindows(report) {
  const groups = report?.command?.data?.groups;
  if (!Array.isArray(groups)) return [];
  return groups.slice(0, 20).flatMap((group) => {
    const label = typeof group?.name === 'string' ? group.name.slice(0, 80) : undefined;
    if (!Array.isArray(group?.buckets)) return [];
    return group.buckets.slice(0, 8).flatMap((bucket) => {
      const kind = typeof bucket?.window === 'string' ? bucket.window.toLowerCase().replace(/[\s_-]/gu, '') : '';
      const minutes = /^(?:window)?(?:5h|5hours?|fivehours?)$/u.test(kind) ? 300
        : /^(?:window)?(?:week|weekly|7d|7days?)$/u.test(kind) ? 10080 : 0;
      const fraction = bucket?.remaining_fraction;
      return quotaWindow(minutes, typeof fraction === 'number' ? (1 - fraction) * 100 : NaN, bucket?.reset_time, label);
    }).sort((left, right) => left.minutes - right.minutes);
  });
}

function quotaResult(windows, reason) {
  return { status: windows.length ? 'available' : 'unavailable', windows, ...(reason ? { reason } : {}) };
}

async function readClaudeQuotas(runtime) {
  const installation = await runtime.installation();
  if (installation.kind !== 'available') return quotaResult([]);

  // OAR uses Claude Code's native get_usage control request in a transient,
  // safe-mode process. Authentication and quota access stay in the CLI.
  const snapshot = await runtime.accountUsage(installation, { timeoutMs: 30_000 });
  if (snapshot.kind === 'available') {
    return quotaResult(snapshot.windows.flatMap(({ id, durationMs, usedRatio, resetsAt, scope }) => {
      const minutes = durationMs / 60_000;
      if (minutes !== 300 && minutes !== 10080) return [];
      const group = scope?.kind === 'model' || scope?.kind === 'models' ? scope.name
        : id === 'seven_day_oauth_apps' ? 'OAuth apps' : undefined;
      return quotaWindow(minutes, usedRatio * 100, resetsAt, group);
    }));
  }
  if (snapshot.kind === 'reauth_required' || snapshot.reason === 'quota_unavailable' ||
    snapshot.reason === 'unsupported_auth_mode' || snapshot.reason === 'access_token_expired') {
    return quotaResult([], 'subscription_required');
  }
  if (snapshot.reason === 'unsupported_installation' || snapshot.reason === 'version_unsupported' ||
    snapshot.reason === 'endpoint_unavailable') {
    return quotaResult([], 'cli_update_required');
  }
  return quotaResult([]);
}

export function createSubscriptionQuotaReader({ claude = claudeRuntime } = {}) {
  const pending = new Map();
  const readers = {
    codex: async () => quotaResult(codexQuotaWindows(await runCodexAppServer('account/rateLimits/read', undefined, { timeoutMs: 15_000 }))),
    kimi: async () => quotaResult(await readKimiQuotas()),
    claude: () => readClaudeQuotas(claude),
    antigravity: async () => quotaResult(await readAntigravityQuotas()),
  };
  return (agent) => {
    if (!Object.hasOwn(readers, agent)) return Promise.resolve(quotaResult([]));
    if (pending.has(agent)) return pending.get(agent);
    const request = readers[agent]().catch(() => quotaResult([])).finally(() => pending.delete(agent));
    pending.set(agent, request);
    return request;
  };
}
