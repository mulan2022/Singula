import { networkOptions } from './network.js';
import { spawnSync } from 'node:child_process';
import { defaultRuntimes } from '@botiverse/oar';
import { loadConfig } from './config.js';
import { SUPPORTED_AGENTS } from './gateway.js';
import { startLocalGateway } from './index.js';
import { listKimiModels } from './kimi-web.js';
import { createPairingOffer, DEFAULT_RELAY_ENDPOINT, loadRelayIdentity } from './relay.js';

const PROBE_TIMEOUT_MS = 8_000;

const HARNESS_META = {
  codex: { label: 'Codex', loginHint: 'codex login' },
  claude: { label: 'Claude Code', loginHint: 'claude' },
  kimi: { label: 'Kimi Code', loginHint: 'kimi login' },
  antigravity: { label: 'Antigravity', loginHint: 'agy login' },
  dsh: { label: 'DSH', loginHint: 'dsh login' },
};

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function probeHarness(id) {
  const meta = HARNESS_META[id] ?? { label: id, loginHint: id };
  let runtime;
  try {
    runtime = defaultRuntimes.require(id);
  } catch {
    return { id, label: meta.label, status: 'unavailable', detail: 'unsupported by OAR' };
  }

  let installation;
  try {
    installation = await withTimeout(runtime.installation(), PROBE_TIMEOUT_MS);
  } catch {
    return { id, label: meta.label, status: 'missing', detail: '未检测到安装' };
  }

  if (installation?.kind !== 'available') {
    return { id, label: meta.label, status: 'missing', detail: '未安装（可选）' };
  }

  const rawVersion = typeof installation.version === 'string' ? installation.version.trim() : '';
  const version = rawVersion === ''
    ? ''
    : /^[0-9]/u.test(rawVersion) ? `v${rawVersion}` : rawVersion;
  if (typeof runtime.authStatus === 'function') {
    try {
      const auth = await withTimeout(runtime.authStatus(installation, networkOptions(id)), PROBE_TIMEOUT_MS);
      if (auth?.kind === 'logged_out') {
        return {
          id,
          label: meta.label,
          status: 'unauthenticated',
          detail: `${version ? `${version} · ` : ''}未登录，请先运行 \`${meta.loginHint}\``,
        };
      }
    } catch {
      // Ignore auth probe errors and fall through to model listing.
    }
  }

  let modelCount = 0;
  if (typeof runtime.listModels === 'function') {
    try {
      const query = id === 'kimi' && installation.via === 'executable'
        ? listKimiModels(installation) : runtime.listModels(installation, networkOptions(id));
      const models = await withTimeout(query, PROBE_TIMEOUT_MS);
      if (models?.kind === 'unauthenticated') {
        return {
          id,
          label: meta.label,
          status: 'unauthenticated',
          detail: `${version ? `${version} · ` : ''}未登录，请先运行 \`${meta.loginHint}\``,
        };
      }
      if (models?.kind === 'ok' && Array.isArray(models.models)) {
        modelCount = models.models.filter((item) => !item?.disabled).length;
      }
    } catch {
      // Ready even if optional model list fails or times out.
    }
  }

  const parts = [];
  if (version) parts.push(version);
  if (modelCount > 0) parts.push(`${modelCount} 个可用模型`);
  return {
    id,
    label: meta.label,
    status: 'ready',
    detail: parts.length > 0 ? `已就绪 (${parts.join(' · ')})` : '已就绪',
  };
}

function copyToClipboard(text) {
  const candidates = process.platform === 'win32'
    ? [['clip', []]]
    : process.platform === 'darwin'
      ? [['pbcopy', []]]
      : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];

  for (const [cmd, args] of candidates) {
    try {
      const result = spawnSync(cmd, args, { input: text, encoding: 'utf8', timeout: 3_000 });
      if (result.status === 0) return true;
    } catch {
      // Try next clipboard helper.
    }
  }
  return false;
}

async function reportHarnesses() {
  console.log('正在扫描本机已安装的 Coding Harness...');

  const results = await Promise.all(SUPPORTED_AGENTS.map((id) => probeHarness(id)));
  console.log('');
  let readyCount = 0;
  for (const item of results) {
    const icon = item.status === 'ready' ? '✓' : item.status === 'unauthenticated' ? '!' : '·';
    if (item.status === 'ready') readyCount += 1;
    console.log(`  ${icon} ${item.label.padEnd(14, ' ')} ${item.detail}`);
  }
  console.log('');
  if (readyCount === 0) {
    console.log('⚠ 当前未检测到已就绪的 Harness。请先安装/登录 Codex、Claude Code、Kimi Code、Antigravity 或 DSH 之一。');
    console.log('');
  } else {
    console.log(`已自动接入 ${readyCount} 个本机 Harness，无需额外配置！`);
    console.log('');
  }
}

async function main() {
  const pairOnly = process.argv.includes('--pair-only') || process.argv.includes('--no-start');
  const skipCopy = process.argv.includes('--no-copy');
  console.log('');
  console.log('==============================================================');
  console.log('  Singula Gateway · 一键接入本地 Harness & Relay 配对');
  console.log('==============================================================');
  console.log('');
  const config = await loadConfig();
  const relayEnabled = process.env.SINGULA_RELAY_DISABLED !== '1';
  const identity = pairOnly || relayEnabled ? await loadRelayIdentity() : undefined;
  if (!pairOnly) {
    console.log(`正在启动 Singula Gateway${relayEnabled ? ' + Relay' : ''}（保持此窗口运行，按 Ctrl+C 停止）...`);
    try {
      if (!await startLocalGateway({ config, identity })) { return; }
    } catch (error) {
      if (error?.code !== 'EADDRINUSE') throw error;
      throw new Error(`地址 ${config.host}:${config.port} 已被占用。如果 Gateway 已在运行，请使用原来的窗口。否则请释放端口，或设置 SINGULA_GATEWAY_PORT 后重试。`, { cause: error });
    }
    // Probing can spawn CLI helpers. Only do it for a successfully bound host.
    if (!relayEnabled) return reportHarnesses();
    console.log('');
  }

  const endpoint = process.env.SINGULA_RELAY_ENDPOINT || DEFAULT_RELAY_ENDPOINT;
  const offer = createPairingOffer({ token: config.token, identity, endpoint });
  const copied = skipCopy ? false : copyToClipboard(offer);

  console.log('--------------------------------------------------------------');
  console.log(`Singula Relay 配对码（请妥善保管${copied ? '，已自动复制到剪贴板' : ''}）：`);
  console.log('');
  console.log(offer);
  console.log('');
  console.log('聊天请在 Singula 的「模型与 API」中连接 Gateway。编程请在 Singula Code 中连接。');
  console.log('--------------------------------------------------------------');
  console.log('');
  if (!pairOnly) await reportHarnesses();
}

main().catch((error) => {
  console.error('Singula setup failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
