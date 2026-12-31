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
const dist = resolve(process.argv[2] || 'singula-code/dist')
if (resolve(dist) === resolve('../singula-code/dist')) {
  console.warn('This is the sibling build. The current repository builds to singula-code/dist.')
}
const name = '测试 安装包.apk'
const bytes = process.argv[3] ? await readFile(process.argv[3]) : Buffer.alloc(30 * 1024 * 1024 + 13, 0x9f)
const workspace = resolve('.local/gateway-apk-fixtures')
await mkdir(workspace, { recursive: true })
const fixture = await mkdtemp(join(workspace, 'download-'))
await writeFile(join(fixture, name), bytes)
const cleanup = []
const quotaReads = []
let claudeSubscription = true
const quotaReset = Date.parse('2026-12-10T15:00:00Z')
const codexInputs = []
const codexRuntime = scriptedRuntime({
  id: 'codex',
  turn: ({ input, say, tool }) => {
    codexInputs.push(input)
    if (process.env.SINGULA_TEST_ACTIVITY === '1') {
      return import('../../singula-code/tests/activity.mjs').then(mod => mod.activityTurn({ fixture, say, tool }))
    }
    say(`安装包 [下载 APK](<${name}>)`)
  },
})
const codexHistory = {
  listThreads: async () => [
    { id: 'busy-codex', name: '占用中的 Codex 会话', cwd: fixture, updatedAt: 1796300000 },
    { id: 'title-codex', name: '[Singula Workspace Note: Current p', cwd: fixture, updatedAt: 1796300020,
      preview: '[Singula Workspace Note: Current project directory is "D:/demo".]\n\n验收修复后的标题' },
  ],
  readThread: async () => [{ role: 'assistant', text: '占用期间依然能看历史正文' }],
}
let resumeAttempts = 0
const { gateway } = await startTestGateway({ after: (callback) => cleanup.push(callback) },
  ({ say }) => say(`安装包 [下载 APK](<${name}>)`), {
    aiMemory: process.env.SINGULA_TEST_CONTINUITY === '1' ? {
      scope: () => ({ workspace: 'default', project: 'fixture' }),
      retrieve: async () => ({ status: 'matched', pages: [{ path: 'decisions/fixture.md', excerpt: 'fixture-context' }] }),
    } : undefined,
    session(installation, options) {
      if (process.env.SINGULA_TEST_RECOVERY === '1' && options.resume === 'title-codex') {
        resumeAttempts++
        throw Object.assign(new Error('missing'), { name: 'SessionNotFoundError' })
      }
      if (options.resume === 'busy-codex') {
        resumeAttempts++
        throw Object.assign(new Error('Native writer details'), { name: 'SessionUnavailableError', reason: 'in_use' })
      }
      return codexRuntime.session(installation, options)
    },
    ...(process.env.SINGULA_TEST_RECOVERY === '1' ? { claudeSession: async () => {
      await new Promise(resolve => setTimeout(resolve, 4000))
      throw new Error('Simulated slow startup')
    } } : {}),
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
const route = process.env.SINGULA_TEST_ROUTE || 'relay'
if (process.env.SINGULA_TEST_RESUME && route === 'relay') {
  // The fixture pipes data only. Simulate loss of both ends of the data
  // socket, leaving the relay control connection available for reconnect.
  const peers = new Map()
  router.on('connection', (socket, req) => {
    const id = new URL(req.url, 'ws://localhost').searchParams.get('connectionId')
    if (!id) return
    const other = peers.get(id)
    if (!other) { peers.set(id, socket); return }
    peers.delete(id)
    socket.once('close', () => other.terminate())
    other.once('close', () => socket.terminate())
  })
}
const modelTest = process.env.SINGULA_TEST_MODELS === '1' ? await import('./model-api-browser.mjs') : null
modelTest?.stubModelApi(gateway, route === 'detach' ? () => {
  for (const client of router.clients) client.terminate()
} : undefined)
const directRoute = actual => ['lan', 'ipv6', 'p2p', 'direct'].includes(actual)
const expectDirect = ['lan', 'break', 'wan'].includes(route)
let relayBytes = 0
router.on('connection', socket => socket.on('message', data => { relayBytes += data.length }))
routeTestRelay(router)
const endpoint = `ws://127.0.0.1:${router.address().port}`
const identity = await loadRelayIdentity({ cwd: fixture })
const host = new RelayHost({ gateway, identity, endpoint, direct: route === 'relay' ? 'off' : 'auto' })
if (route !== 'native') host.start()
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
  for (let attempt = 0; attempt < (modelTest ? 80 : Number(process.env.SINGULA_TEST_ATTEMPTS || 600)); attempt++) {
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
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 830, deviceScaleFactor: 2, mobile: true })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    if (${process.env.SINGULA_TEST_COLD_LAN === '1'}) localStorage.setItem('singula.code.route-policy.v1', 'fixed')
    localStorage.setItem('chat-demo:folder:default:chat-demo:api-key', 'fixture-api-key')
    const BrowserWebSocket = window.WebSocket
    window.relayAttempts = 0
    window.WebSocket = class extends BrowserWebSocket {
      send(data) {
        if (window.dropOutgoing) { window.droppedOutgoing++; return }
        super.send(data)
      }
      constructor(url, protocols) {
        const target = new URL(url)
        if (target.host === 'relay.paseo.sh') window.relayAttempts++
        super(target.host === 'relay.paseo.sh' ? ${JSON.stringify(endpoint)} + target.pathname + target.search : url, protocols)
      }
    }
    if (${!!modelTest}) {
      let paired = ''
      window.AndroidModelGateway = { saved: () => paired, save(value) { paired = value; return true } }
    } else {
      window.AndroidCodeHost = { hide() {}, gatewayRelaySave() {} }
    }
    const route = ${JSON.stringify(route)}
    if (route === 'fallback') {
      window.lanAttempts = 0
      window.AndroidGatewayLan = {
        discover(id) {
          window.lanAttempts++
          setTimeout(() => window.dispatchEvent(new CustomEvent('singula-lan',{detail:[id,'close','']})),20)
        },
        close(){}, buffered(){return 0}, write(){throw Error('failed discovery cannot send')}
      }
    }
    if (route === 'unsupported') window.RTCPeerConnection = undefined
    else {
      const PC = window.RTCPeerConnection
      window.RTCPeerConnection = class extends PC {
        constructor(config) {
          if (route === 'wan' && !config.iceServers.length) throw new Error('Simulated unavailable LAN')
          super(config)
          this.addEventListener('iceconnectionstatechange', () => window.connectionEvents.push(['ice', this.iceConnectionState]))
        }
        createDataChannel(...args) {
          const dc = super.createDataChannel(...args)
          window.testDirect = dc
          window.testPC = this
          for (const type of ['open', 'close', 'error']) dc.addEventListener(type, () => window.connectionEvents.push(['data', type]))
          return dc
        }
      }
    }
    let parts = []
    let partialKey
    window.offsets = []
    window.uploads = []
    window.created = []
    window.completed = []
    window.switchTest = ${process.env.SINGULA_TEST_SWITCH === '1'}
    window.held = []
    window.releaseHeld = () => {
      window.hold = null
      for (const detail of window.held.splice(0)) window.dispatchEvent(new CustomEvent('android-gateway-event', { detail }))
    }
    window.resyncs = 0
    window.turns = 0
    window.opens = 0
    window.connectionEvents = []
    window.addEventListener('error', event => window.connectionEvents.push(['error', event.message]))
    let interrupt = true
    let loseResponse = true
    const timeout = window.setTimeout.bind(window)
    // Only accelerate the first deliberately lost response in each direction.
    // Subsequent blocks keep production deadlines, even under heavy CPU load.
    let firstDownload = true
    let firstUpload = true
    window.setTimeout = (callback, ms, ...args) => {
      if (ms === 30000 && firstDownload) { firstDownload = false; ms = 1500 }
      else if (ms === 30000 && window.dropEnd && firstUpload) { firstUpload = false; ms = 1500 }
      return timeout(callback, ms, ...args)
    }
    window.addEventListener('android-gateway-event', event => {
      if (typeof event.detail !== 'string') return
      const msg = JSON.parse(event.detail)
      if (window.emulateLegacy && ['session/created','session/sync/result','sessions/list/result',
          'session/history/result','workspace/write/result','session/prompt/result','error'].includes(msg.type)) {
        delete msg.requestId
        delete msg.inputId
        if (msg.type === 'error') delete msg.sessionId
        Object.defineProperty(event, 'detail', { value: JSON.stringify(msg) })
      }
      if (/^(gateway|session|sessions)[/]/.test(msg.type)) {
        window.connectionEvents.push([msg.type, msg.protocol])
      }
      if (window.hold === msg.type) {
        window.held.push(event.detail)
        event.stopImmediatePropagation()
        return
      }
      if (msg.type === 'session/created') window.created.push(msg.sessionId)
      if (msg.type === 'session/event' && msg.event.kind === 'turn_ended') window.completed.push(msg.sessionId)
      if (msg.type === 'gateway/open') window.opens++
      if (msg.type === 'session/status/result' && window.loseHeartbeat) {
        window.loseHeartbeat = false
        event.stopImmediatePropagation()
      }
      if (msg.type === 'workspace/upload/result') {
        window.uploads.push(msg.offset)
        if (route === 'break' && window.uploads.length === 29) window.testDirect.close()
        if (!window.switchTest && window.uploads.length === 1) event.stopImmediatePropagation()
      }
      if (msg.type === 'session/event' && msg.event.kind === 'turn_ended') {
        window.turns++
        if (window.dropEnd) {
          window.dropEnd = false
          event.stopImmediatePropagation()
        }
      }
      if (msg.type === 'session/sync/result') window.resyncs++
      if (msg.type !== 'workspace/download/result') return
      window.offsets.push([msg.offset, atob(msg.base64).length, msg.requestId])
      if (loseResponse) {
        loseResponse = false
        event.stopImmediatePropagation()
        timeout(() => window.dispatchEvent(new CustomEvent('android-gateway-event', { detail: event.detail })), 1650)
      }
    }, true)
    window.AndroidLocalFiles = {
      begin() { parts = []; return true },
      resumeDownload(key) {
        if (key !== partialKey) { parts = []; partialKey = key }
        return parts.reduce((n, part) => n + part.length, 0)
      },
      pauseDownload() { window.paused = parts.reduce((n, part) => n + part.length, 0) },
      append(chunk) {
        if (interrupt && parts.length === 2) { interrupt = false; return false }
        parts.push(Uint8Array.from(atob(chunk), ch => ch.charCodeAt(0)))
        return true
      },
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
  if (route === 'native') {
    const { installLan } = await import('./lan-browser.mjs')
    await installLan({gateway,identity,token:TEST_TOKEN,fixture,send,socket,cleanup})
  }
  await send('Page.navigate', { url: origin })
  try {
    await runGatewayChecks()
  } catch (error) {
    console.error(await evaluate('window.connectionEvents.slice(-22)'))
    console.error(await evaluate('document.body.innerText'))
    throw error
  }

  async function runGatewayChecks() {
    if (process.env.SINGULA_TEST_CONTINUITY === '1') {
      const { checkContinuity } = await import('../../singula-code/tests/browser.mjs')
      if (process.env.SINGULA_TEST_NETWORK === '1') gateway.setProxyUnavailable(true)
      return checkContinuity({ offer, fixture, setProxy: value => gateway.setProxyUnavailable(value), setValue, clickText, clickSelector, waitFor, evaluate, codexInputs, route, send,
        resumeCount: () => resumeAttempts })
    }
    if (modelTest) {
      await modelTest.checkModels({ offer, clickText, clickSelector, setValue, waitFor, evaluate, route, send })
      return
    }
    await setValue('#code-relay-offer', offer)
    await clickText('连接')
    if (route === 'native') {
      await waitFor(() => evaluate('!!document.querySelector("#gateway-agent option[value=codex]")'), 'local agents')
      await setValue('#gateway-agent', 'codex')
      await setValue('#gateway-cwd', fixture)
      await clickText('加载')
      await clickSelector('#gateway-prompt')
      await waitFor(() => evaluate('document.querySelector("[data-testid=gateway-route]")?.dataset.route === "lan"'), 'private LAN')
      assert.equal(await evaluate('window.relayAttempts'), 0)
      console.log('PASS Code discovers paired Gateway and starts a session on LAN without a public socket')
      return
    }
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
    await waitFor(() => evaluate('document.body.innerText.includes("验收修复后的标题")'), 'clean title')
    assert.equal(await evaluate('document.body.innerText.includes("Singula Workspace Note")'), false)
    await waitFor(() => evaluate(`document.body.innerText.includes('同一个 Gateway 已打开的会话可以直接切回。')`), 'the Codex history hint')
    await clickSelector('[data-testid="gateway-history-busy-codex"]')
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=history-watch]")'), 'read-only history')
    assert.equal(resumeAttempts, 0, 'viewing history must not take a writer lock')
    await clickText('接着聊')
    await waitFor(() => evaluate(`document.body.innerText.includes('另一端的 Codex 正在使用这条会话。')`), 'the active Codex writer error')
    assert.match(await evaluate('document.body.innerText'), /占用期间依然能看历史正文/u)
    assert.ok(await evaluate('!!document.querySelector("[data-testid=history-watch]")'))
    assert.doesNotMatch(await evaluate('document.body.innerText'), /正在创建会话/u)
    assert.equal(await evaluate('!!document.querySelector("#gateway-prompt:not([disabled])")'), false)
    await clickText('接着聊')
    await waitFor(() => resumeAttempts === 2, 'retrying the original Codex session')
    await waitFor(() => evaluate(`document.body.innerText.includes('另一端的 Codex 正在使用这条会话。')`), 'second writer rejection')
    await clickText('返回历史')
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=gateway-history-busy-codex]:not([disabled])")'), 'returning to history')
    await clickSelector('[data-testid="gateway-new-tab"]')
    console.log('PASS the locked Codex session preserves readable history and offers retry and back navigation')
    await setValue('#gateway-cwd', fixture)
    await clickText('加载')
    await clickSelector('#gateway-prompt')
    const routeName = () => evaluate('document.querySelector("[data-testid=gateway-route]")?.dataset.route')
    if (expectDirect) {
      const started = Date.now()
      await waitFor(async () => {
        const actual = await routeName()
        if (Date.now() - started > 20000) throw new Error('Direct negotiation failed, route: ' + actual)
        return directRoute(actual)
      }, 'WebRTC direct')
    } else assert.equal(await routeName(), 'relay')
    console.log('PASS negotiated route', await routeName())
    if (process.env.SINGULA_TEST_SWITCH === '1') {
      const { checkSwitching } = await import('./gateway-switching.mjs')
      await checkSwitching({ evaluate, setValue, clickText, clickSelector, waitFor, fixture, codexInputs })
      return
    }
    await clickText('订阅额度')
    assert.match(await quotaText('Codex', '剩余 89%'), /5 小时[\s\S]*剩余 31%[\s\S]*7 天[\s\S]*剩余 89%/u)
    assert.deepEqual(quotaReads, ['claude', 'claude', 'kimi', 'antigravity', 'codex'])
    await clickText('关闭')
    console.log('PASS current harness loads first and each switch requests only that harness')
    await clickText('打开边栏')
    await waitFor(() => evaluate(`document.body.innerText.includes('同一个 Gateway 已打开的会话可以直接切回。')`), 'the Codex sidebar hint')
    const editTitle = async (from, to) => {
      await waitFor(() => evaluate(`(() => {
        const button = [...document.querySelectorAll('button[aria-label="重命名会话"]')]
          .find(el => el.parentElement.innerText.includes(${JSON.stringify(from)}))
        if (!button) return false
        button.click()
        return true
      })()`), 'rename button')
      await setValue('input[aria-label="重命名会话"]', to)
      await clickSelector('form:has(input[aria-label="重命名会话"]) button[type="submit"]')
    }
    await editTitle('验收修复后的标题', '本机项目名')
    await waitFor(() => evaluate('document.body.innerText.includes("本机项目名")'), 'local rename')
    await editTitle('本机项目名', '')
    await waitFor(() => evaluate('document.body.innerText.includes("验收修复后的标题")'), 'title reset')
    console.log('PASS workspace note filtering, local rename and reset')
    await clickText('项目文件')
    await clickSelector(`[data-testid="workspace-entry-${name}"]`)
    const downloadStart = Date.now()
    const relayAtStart = relayBytes
    await clickSelector('[data-testid="workspace-download"]')
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=workspace-progress]")'), 'download progress')
    const paused = await waitFor(() => evaluate('window.paused'), 'saving a partial transfer')
    assert.equal(paused, 65536)
    assert.equal(await evaluate('!!window.savedApk'), false)
    const before = await evaluate('window.offsets')
    assert.deepEqual(before.slice(0, 2).map(row => row.slice(0, 2)), [[0, 65536], [0, 32768]])
    assert.notEqual(before[0][2], before[1][2])
    await clickSelector('[data-testid="workspace-download"]')
    const saved = await waitFor(() => evaluate('window.savedApk'), 'the APK save picker')
    assert.equal(await evaluate('window.offsets[' + before.length + '][0]'), paused)
    console.log('PASS lost reply, smaller retry, interrupted write, resume without duplicating bytes')
    console.log('Download with injected failure (ms, response count)', Date.now()-downloadStart, await evaluate('window.offsets.length'))
    assert.deepEqual(saved, {
      name, type: 'application/vnd.android.package-archive', bytes: bytes.length,
      hash: createHash('sha256').update(bytes).digest('hex'),
    })
    await clickText('返回对话')
    const uploadStart = Date.now()
    await evaluate(`(() => {
      const data = new Uint8Array(30 * 1024 * 1024 + 13)
      for(let i=0;i<data.length;i++) data[i]=i%251
      const dt = new DataTransfer()
      dt.items.add(new File([data], '实测.bin'))
      const input = document.querySelector('[data-testid=gateway-attach-input]')
      input.files = dt.files
      input.dispatchEvent(new Event('change', {bubbles:true}))
      window.dropEnd = true
      window.baseline = window.resyncs
    })()`)
    await setValue('#gateway-prompt', '确认大文件')
    await clickText('发送')
    await waitFor(() => evaluate('window.turns === 1'), 'finish large upload')
    const uploaded = await readFile(join(fixture, '实测.bin'))
    assert.equal(uploaded.length, 30 * 1024 * 1024 + 13)
    assert(uploaded.every((b,i) => b === i%251))
    assert.equal(await evaluate('window.uploads.filter(offset=>offset===0).length'), 2)
    console.log('PASS 30 MiB upload with lost acknowledgement (ms, response count)', Date.now()-uploadStart, await evaluate('window.uploads.length'))
    const wire = relayBytes - relayAtStart
    console.log('Relay payload bytes during download and upload', wire)
    if (expectDirect && route !== 'break') {
      assert(wire < 128 * 1024, 'file traffic leaked onto the Relay')
      assert(directRoute(await routeName()))
    } else {
      assert(wire > 1024 * 1024, 'expected relay traffic')
      assert.equal(await routeName(), 'relay')
    }
    await waitFor(() => evaluate('window.resyncs > window.baseline && !document.body.innerText.includes("正在运行")'), 'missed final event auto-repair')
    assert.equal(await evaluate('window.turns'), 1)
    assert.equal(await evaluate('document.body.innerText.includes("Singula Workspace Note")'), false)
    console.log('PASS lost terminal event automatically synchronized without a duplicate turn')
    if (expectDirect) {
      await setValue('#gateway-prompt', '继续验收')
      await clickText('发送')
      await waitFor(() => evaluate('window.turns === 2'), 'followup after transfer')
      console.log('PASS followup prompt on current route')
    } else {
      await evaluate(`(() => {
        window.beforeReconnect = window.opens
        window.baseline = window.resyncs
        window.loseHeartbeat = true
        window.dispatchEvent(new Event('online'))
      })()`)
      await waitFor(() => evaluate('!window.loseHeartbeat'), 'one unanswered health check')
      await waitFor(() => evaluate('window.opens > window.beforeReconnect && window.resyncs > window.baseline'),
        'automatic reconnect after silent channel failure')
      assert.equal(await evaluate('window.turns'), 1)
      assert.equal(await evaluate('document.body.innerText.split("确认大文件").length - 1'), 1)
      console.log('PASS unanswered health probe causes reconnect and one synced copy of the original turn')
      await setValue('#gateway-prompt', '未送达的草稿')
      await evaluate('window.droppedOutgoing = 0; window.dropOutgoing = true')
      await clickText('发送')
      await waitFor(() => evaluate('window.droppedOutgoing > 0'), 'dropping the encrypted prompt frame')
      await evaluate('window.dropOutgoing = false; window.dispatchEvent(new Event("online"))')
      await waitFor(() => evaluate('document.querySelector("#gateway-prompt").value === "未送达的草稿" && document.body.innerText.includes("未确认送达")'),
        'unconfirmed prompt restored as draft')
      assert.equal(await evaluate('window.turns'), 1)
      console.log('PASS unconfirmed send restored as a draft without automatically replaying it')
      await setValue('#gateway-prompt', '发我 APK')
      await clickText('发送')
      await waitFor(() => evaluate('window.turns === 2'), 'new message after reconnect')
      await clickSelector(`[data-workspace-path="${name}"]`)
      await waitFor(() => evaluate('!!document.querySelector("[data-testid=workspace-download]:not([disabled])")'),
        'the download button for a file mentioned in chat')
      console.log(`PASS APK workspace and conversation entry points, encrypted Relay, Android save bridge, SHA-256 (${saved.bytes} bytes)`)
    }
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
