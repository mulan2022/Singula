import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createPairingOffer, loadRelayIdentity, RelayHost } from '../../gateway/src/relay.js'
import { routeTestRelay, scriptedRuntime, startTestGateway, TEST_TOKEN } from '../../gateway/tests/helpers.js'

const { WebSocketServer } = createRequire(new URL('../../gateway/package.json', import.meta.url))('ws')
const dist = resolve(process.argv[2] || 'dist')
const name = '测试 安装包.apk'
const bytes = process.argv[3] ? await readFile(process.argv[3]) : Buffer.alloc(17 * 1024 * 1024 + 13, 0x9f)
const workspace = resolve('.local/gateway-apk-fixtures')
await mkdir(workspace, { recursive: true })
const fixture = await mkdtemp(join(workspace, 'download-'))
await writeFile(join(fixture, name), bytes)
const cleanup = []
const quotaReads = []
let claudeSubscription = true
const quotaReset = Date.parse('2026-12-10T15:00:00Z')
const codexRuntime = scriptedRuntime({ id: 'codex', turn: ({ say }) => say(`安装包 [下载 APK](<${name}>)`) })
const codexHistory = {
  listThreads: async () => [{ id: 'busy-codex', name: '占用中的 Codex 会话', cwd: fixture, updatedAt: 1796300000 }],
  readThread: async () => [{ role: 'assistant', text: '占用期间依然能看历史正文' }],
}
let resumeAttempts = 0
const { gateway } = await startTestGateway({ after: (callback) => cleanup.push(callback) },
  ({ say }) => say(`安装包 [下载 APK](<${name}>)`), {
    session(installation, options) {
      if (options.resume === 'busy-codex') {
        resumeAttempts++
        throw Object.assign(new Error('Native writer details'), { name: 'SessionUnavailableError', reason: 'in_use' })
      }
      return codexRuntime.session(installation, options)
    },
    histories: Object.fromEntries(['codex', 'kimi', 'claude', 'antigravity', 'dsh'].map((agent) =>
      [agent, agent === 'codex' ? codexHistory : { listThreads: async () => [] }])),
    readQuotas: async (agent) => {
      quotaReads.push(agent)
      if (agent === 'claude' && !claudeSubscription) {
        return { status: 'unavailable', windows: [], reason: 'subscription_required' }
      }
      const windows = {
        codex: [{ minutes: 300, remainingPercent: 31 }, { minutes: 10080, remainingPercent: 89 }],
        kimi: [{ minutes: 300, remainingPercent: 100 }],
        claude: [{ minutes: 300, remainingPercent: 47, resetsAt: quotaReset },
          { minutes: 10080, remainingPercent: 84, resetsAt: quotaReset },
          { minutes: 10080, remainingPercent: 95, group: 'Sonnet', resetsAt: quotaReset }],
        antigravity: [{ minutes: 10080, remainingPercent: 70, group: 'Gemini Models', resetsAt: quotaReset }],
      }
      return { status: 'available', windows: windows[agent] }
    },
  })
const router = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(router, 'listening')
routeTestRelay(router)
const endpoint = `ws://127.0.0.1:${router.address().port}`
const identity = await loadRelayIdentity({ cwd: fixture })
const host = new RelayHost({ gateway, identity, endpoint })
host.start()
const offer = createPairingOffer({ token: TEST_TOKEN, identity })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname
    const path = resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname))
    if (!path.startsWith(dist + sep)) throw new Error('Invalid path')
    response.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream')
    response.end(await readFile(path))
  } catch {
    response.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}`
const profile = await mkdtemp(join(fixture, 'browser-'))
const browser = spawn(process.env.BROWSER_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore', windowsHide: true })
let socket

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await check()
    if (result) return result
    await pause(150)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

try {
  const port = await waitFor(async () => {
    try { return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0] } catch { return null }
  }, 'Edge DevTools')
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  socket = new WebSocket(pages.find((item) => item.type === 'page').webSocketDebuggerUrl)
  await once(socket, 'open')
  let sequence = 0
  const callbacks = new Map()
  socket.addEventListener('message', ({ data }) => {
    const answer = JSON.parse(data)
    const callback = callbacks.get(answer.id)
    if (callback) {
      callbacks.delete(answer.id)
      if (answer.error) callback.reject(answer.error)
      else callback.resolve(answer.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    callbacks.set(++sequence, { resolve, reject })
    socket.send(JSON.stringify({ id: sequence, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  const clickText = (label) => waitFor(() => evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(item => !item.disabled &&
      item.getClientRects().length && (item.innerText.trim() === ${JSON.stringify(label)} ||
        item.getAttribute('aria-label') === ${JSON.stringify(label)}))
    if (!button) return false
    button.click()
    return true
  })()`), `button ${label}`)
  const clickSelector = (selector) => waitFor(() => evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)})
    if (!button || button.disabled || !button.getClientRects().length) return false
    button.click()
    return true
  })()`), selector)
  const setValue = (selector, value) => waitFor(() => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    if (!field || field.disabled) return false
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)})
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    return true
  })()`), selector)

  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 830, deviceScaleFactor: 2, mobile: true })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    localStorage.setItem('chat-demo:folder:default:chat-demo:api-key', 'fixture-api-key')
    const BrowserWebSocket = window.WebSocket
    window.WebSocket = class extends BrowserWebSocket {
      constructor(url, protocols) {
        const target = new URL(url)
        super(target.host === 'relay.paseo.sh' ? ${JSON.stringify(endpoint)} + target.pathname + target.search : url, protocols)
      }
    }
    window.AndroidCodeHost = { hide() {}, gatewayRelaySave() {} }
    let parts = []
    window.AndroidLocalFiles = {
      begin() { parts = []; return true },
      append(chunk) { parts.push(Uint8Array.from(atob(chunk), ch => ch.charCodeAt(0))); return true },
      chooseDestination(name, type) {
        new Blob(parts, { type }).arrayBuffer().then(async buffer => {
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
          window.savedApk = { name, type, bytes: buffer.byteLength,
            hash: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') }
        })
        return true
      },
      cancel() { parts = [] },
    }
  ` })
  await send('Page.navigate', { url: origin })
  try {
    await clickText('Code')
    await setValue('#code-relay-offer', offer)
    await clickText('连接')
    await setValue('#gateway-agent', 'claude')
    await clickText('订阅额度')
    const quotaText = (agent, expected) => waitFor(async () => {
      const text = await evaluate(`document.querySelector('[role=dialog] section[aria-label=${JSON.stringify(agent)}]')?.innerText`)
      return text?.includes(expected) && text
    }, `${agent} quota result`)
    assert.match(await quotaText('Claude Code', '剩余 95%'),
      /5 小时[\s\S]*剩余 47%[\s\S]*重置[\s\S]*7 天[\s\S]*剩余 84%[\s\S]*Sonnet[\s\S]*剩余 95%/u)
    assert.deepEqual(quotaReads, ['claude'])
    claudeSubscription = false
    await clickText('刷新额度')
    await quotaText('Claude Code', 'API 或中转用量请到服务商查看')
    assert.equal(await evaluate(`document.querySelectorAll('section[aria-label="Claude Code"] progress').length`), 0)
    await clickText('Kimi Code')
    const kimi = await quotaText('Kimi Code', '剩余 100%')
    assert.match(kimi, /5 小时[\s\S]*剩余 100%/u)
    assert.doesNotMatch(kimi, /7 天/u)
    await clickText('Antigravity')
    assert.match(await quotaText('Antigravity', '剩余 70%'), /Gemini Models[\s\S]*7 天[\s\S]*剩余 70%[\s\S]*重置/u)
    await clickText('DSH')
    await quotaText('DSH', 'DeepSeek 开放平台查看账户余额')
    assert.deepEqual(quotaReads, ['claude', 'claude', 'kimi', 'antigravity'])
    await clickText('关闭')
    await setValue('#gateway-agent', 'codex')
    await clickSelector('[data-testid="gateway-history-tab"]')
    await waitFor(() => evaluate(`document.body.innerText.includes('同一个 Gateway 已打开的会话可以直接切回。')`), 'the Codex history hint')
    await clickSelector('[data-testid="gateway-history-busy-codex"]')
    await waitFor(() => evaluate(`document.body.innerText.includes('另一端的 Codex 正在使用这条会话。')`), 'the active Codex writer error')
    assert.match(await evaluate('document.body.innerText'), /占用期间依然能看历史正文/u)
    assert.match(await evaluate('document.body.innerText'), /只读历史/u)
    assert.doesNotMatch(await evaluate('document.body.innerText'), /正在创建会话/u)
    assert.equal(await evaluate('document.querySelector("#gateway-prompt").disabled'), true)
    await clickText('重试恢复')
    await waitFor(() => resumeAttempts === 2, 'retrying the original Codex session')
    await clickText('返回历史')
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=gateway-history-busy-codex]:not([disabled])")'), 'returning to history')
    await clickSelector('[data-testid="gateway-new-tab"]')
    console.log('PASS the locked Codex session preserves readable history and offers retry and back navigation')
    await setValue('#gateway-cwd', fixture)
    await clickText('加载')
    await clickSelector('#gateway-prompt')
    await clickText('订阅额度')
    assert.match(await quotaText('Codex', '剩余 89%'), /5 小时[\s\S]*剩余 31%[\s\S]*7 天[\s\S]*剩余 89%/u)
    assert.deepEqual(quotaReads, ['claude', 'claude', 'kimi', 'antigravity', 'codex'])
    await clickText('关闭')
    console.log('PASS current harness loads first and each switch requests only that harness via the encrypted Relay')
    await clickText('打开边栏')
    await waitFor(() => evaluate(`document.body.innerText.includes('同一个 Gateway 已打开的会话可以直接切回。')`), 'the Codex sidebar hint')
    await clickText('项目文件')
    await clickSelector(`[data-testid="workspace-entry-${name}"]`)
    await clickSelector('[data-testid="workspace-download"]')
    const saved = await waitFor(() => evaluate('window.savedApk'), 'the APK save picker')
    assert.deepEqual(saved, {
      name, type: 'application/vnd.android.package-archive', bytes: bytes.length,
      hash: createHash('sha256').update(bytes).digest('hex'),
    })
    await clickText('返回对话')
    await setValue('#gateway-prompt', '发我 APK')
    await clickText('发送')
    await clickSelector(`[data-workspace-path="${name}"]`)
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=workspace-download]:not([disabled])")'),
      'the download button for a file mentioned in chat')
    console.log(`PASS APK workspace and conversation entry points, encrypted Relay, Android save bridge, SHA-256 (${saved.bytes} bytes)`)
  } catch (error) {
    console.error(await evaluate('document.body.innerText'))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
  host.close()
  for (const client of router.clients) client.terminate()
  await new Promise((done) => router.close(done))
  for (const close of cleanup) await close()
}
