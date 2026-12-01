import { spawn } from 'node:child_process';

export const defaultKimiExecutable = process.platform === 'win32' ? 'kimi.exe' : 'kimi';

/** Run read-only requests on a short-lived Kimi Web server without opening a session. */
export async function withKimiWeb(executable, read) {
  const child = spawn(executable, ['web', '--json', '--port', '0'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  let timer;
  try {
    const info = await new Promise((resolve, reject) => {
      let received = '';
      timer = setTimeout(() => reject(new Error('Kimi Web did not start.')), 10_000);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Kimi Web exited.')));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (part) => {
        received += part;
        const end = received.indexOf('\n');
        if (received.length > 16_384) {
          reject(new Error('Kimi Web returned an invalid response.'));
          return;
        }
        if (end < 0) return;
        child.stdout.removeAllListeners('data');
        child.stdout.resume();
        try { resolve(JSON.parse(received.slice(0, end))); } catch {
          reject(new Error('Kimi Web returned an invalid response.'));
        }
      });
    });
    clearTimeout(timer);
    const origin = new URL(info.origin);
    if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port ||
      origin.username || origin.password || typeof info.token !== 'string' || !info.token) {
      throw new Error('Kimi Web returned an invalid local connection.');
    }
    const get = async (pathname) => {
      const url = new URL(pathname, origin.origin);
      if (url.origin !== origin.origin) throw new Error('Invalid Kimi Web route.');
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${info.token}` }, redirect: 'error', signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error('Kimi Web could not complete the request.');
      return response.json();
    };
    return await read(get);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

export function listKimiModels(installation) {
  return withKimiWeb(installation.command, async (get) => {
    const [catalog, config] = await Promise.all([get('/api/v1/models'), get('/api/v1/config')]);
    if (catalog?.code !== 0 || config?.code !== 0 || !Array.isArray(catalog.data?.items)) {
      return { kind: 'unsupported' };
    }
    const models = catalog.data.items.flatMap((model) => {
      if (typeof model?.model !== 'string' || model.model === '') return [];
      const supports = model.support_efforts ?? config.data?.models?.[model.model]?.support_efforts;
      const effort = model.default_effort ?? config.data?.models?.[model.model]?.default_effort;
      return [{
        id: model.model,
        ...(typeof model.display_name === 'string' ? { displayName: model.display_name } : {}),
        ...(Array.isArray(supports) ? { effortLevels: supports.filter((value) => typeof value === 'string') } : {}),
        ...(typeof effort === 'string' ? { defaultEffort: effort } : {}),
        ...(model.model === config.data?.default_model ? { default: true } : {}),
      }];
    });
    return { kind: 'ok', models };
  });
}
