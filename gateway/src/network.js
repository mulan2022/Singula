import net from 'node:net';

// OAR merges this overlay into the individual child. DSH reads lowercase first.
export function networkOptions(agent, env = process.env) {
  if (agent !== 'dsh') return {};
  const bypass = (env.no_proxy?.trim() || env.NO_PROXY || '').split(/[,\s]+/).filter(Boolean);
  if (!bypass.includes('*') && !bypass.some(name => name.toLowerCase() === 'api.deepseek.com')) {
    bypass.push('api.deepseek.com');
  }
  const value = bypass.join(',');
  return { env: { NO_PROXY: value, no_proxy: value } };
}

// Check the configured listener only. No credentials or requests to a model.
export async function proxyUnavailable(env = process.env) {
  const raw = [env.https_proxy, env.HTTPS_PROXY, env.all_proxy, env.ALL_PROXY, env.http_proxy, env.HTTP_PROXY]
    .find(value => value?.trim());
  if (!raw) return false;
  const url = URL.parse(raw.includes('://') ? raw : 'http://' + raw);
  if (!url?.hostname) return true;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : url.protocol.startsWith('socks') ? 1080 : 80));
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const finish = failed => { socket.destroy(); resolve(failed); };
    socket.once('connect', () => finish(false));
    socket.once('error', () => finish(true));
    socket.setTimeout(1500, () => finish(true));
    socket.unref();
  });
}

export function monitorProxy(gateway, check = proxyUnavailable, interval = 15000) {
  let last, timer, stopped = false;
  async function poll() {
    const failed = await check().catch(() => true);
    if (stopped) return;
    if (last !== failed) {
      if (failed) console.warn('⚠ 无法连接配置的代理端口。请检查代理是否已启动，Codex 可能无法联网。DSH 的 DeepSeek 官方 API 默认直连。');
      else if (last) console.log('代理端口已恢复连接。');
      last = failed;
      gateway.setProxyUnavailable(failed);
    }
    timer = setTimeout(poll, interval);
    timer.unref();
  }
  void poll();
  return () => { stopped = true; clearTimeout(timer); };
}
