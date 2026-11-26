import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;

function parsePort(value, source) {
  const port = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${source} must be an integer between 0 and 65535.`);
  }
  return port;
}

function storedConfig(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The gateway config file must contain a JSON object.');
  }

  const host = value.host ?? DEFAULT_HOST;
  if (typeof host !== 'string' || host.trim() === '') {
    throw new Error('The gateway config host must be a non-empty string.');
  }
  if (value.token !== undefined && (typeof value.token !== 'string' || value.token === '')) {
    throw new Error('The gateway config token must be a non-empty string.');
  }

  return {
    token: value.token,
    host,
    port: parsePort(value.port ?? DEFAULT_PORT, 'The gateway config port'),
  };
}

function environmentOverride(env, name, value) {
  const override = env[name];
  if (override === undefined) return value;
  if (override === '') throw new Error(`${name} must not be empty.`);
  return override;
}

/** Load the local pairing config, creating its token on first use. */
export async function loadConfig({ cwd = process.cwd(), env = process.env, homeDir = os.homedir() } = {}) {
  const localDirectory = path.join(cwd, '.local');
  const configPath = path.join(localDirectory, 'config.json');
  let stored;
  let shouldWrite = false;

  try {
    stored = storedConfig(JSON.parse(await readFile(configPath, 'utf8')));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    stored = { host: DEFAULT_HOST, port: DEFAULT_PORT };
    shouldWrite = true;
  }

  if (stored.token === undefined) {
    stored = { ...stored, token: randomBytes(32).toString('base64url') };
    shouldWrite = true;
  }

  if (shouldWrite) {
    await mkdir(localDirectory, { recursive: true, mode: 0o700 });
    await writeFile(configPath, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  }

  const mirrorDirectory = path.join(homeDir, '.singula');
  await mkdir(mirrorDirectory, { recursive: true, mode: 0o700 });
  await writeFile(path.join(mirrorDirectory, 'gateway.json'), `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });

  const token = environmentOverride(env, 'SINGULA_GATEWAY_TOKEN', stored.token);
  const host = environmentOverride(env, 'SINGULA_GATEWAY_HOST', stored.host);
  const portValue = environmentOverride(env, 'SINGULA_GATEWAY_PORT', stored.port);
  if (typeof host !== 'string' || host.trim() === '') {
    throw new Error('SINGULA_GATEWAY_HOST must be a non-empty string.');
  }

  return {
    token,
    host,
    port: parsePort(portValue, 'SINGULA_GATEWAY_PORT'),
  };
}
