import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const report = text => process.stdout.write(text + '\n');
const helper = fileURLToPath(new URL('./cliproxy.py', import.meta.url));
const configFile = cwd => path.join(cwd, '.local', 'cliproxy.json');

// Opt-in per installation. Do not read or pass CLIProxyAPI keys in the Gateway.
export async function ensureCLIProxy({ cwd = process.cwd(), execute = run, log = report } = {}) {
  let raw;
  try {
    raw = await readFile(configFile(cwd), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') { log('CLIProxyAPI 配置读取失败，Gateway 继续运行。'); }
    return;
  }
  try {
    const { home, python, showPanel = true } = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!path.isAbsolute(home) || !path.isAbsolute(python) || typeof showPanel !== 'boolean') {
      throw new Error('invalid config');
    }
    const args = ['-I', '-X', 'utf8', helper, home];
    if (showPanel) { args.push('--panel'); }
    const { stdout } = await execute(python, args, {
      cwd, windowsHide: true, timeout: 24000, maxBuffer: 8192, encoding: 'utf8',
    });
    const result = JSON.parse(stdout);
    if (result.error === 'port') {
      log('CLIProxyAPI 的 8317 端口已被其他程序占用，未发送密钥。Gateway 继续运行。');
      return;
    } else if (!result.ready) {
      log('CLIProxyAPI 本机接口未就绪，请在多渠道管理窗口检查。Gateway 继续运行。');
    } else {
      log(`CLIProxyAPI 已${result.started ? '启动' : '在线'} · 127.0.0.1:8317`);
    }
    if (showPanel && !result.panel) { log('CLIProxyAPI 管理窗口未打开，可单独运行「打开控制台.cmd」。'); }
  } catch {
    log('CLIProxyAPI 联动启动失败，请检查 .local/cliproxy.json 和本机控制台。Gateway 继续运行。');
  }
}

export async function localGatewayOnline({ host, port }) {
  // An ordinary Code-only setup must not contact an unrelated port owner.
  if (!existsSync(configFile(process.cwd()))) { return false; }
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) || !port) { return false; }
  try {
    const response = await fetch(`http://${host === '::1' ? '[::1]' : host}:${port}/health`, {
      redirect: 'error', signal: AbortSignal.timeout(1200),
    });
    return response.ok && (await response.json())?.ok === true;
  } catch {
    return false;
  }
}
