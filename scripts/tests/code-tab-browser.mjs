import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const bundledWeb = resolve(process.argv[2])
const scripts = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((request, response) => {
  const name = new URL(request.url, 'http://127.0.0.1').pathname
  const path = resolve(bundledWeb, '.' + (name === '/' ? '/index.html' : name))
  try {
    if (!path.startsWith(bundledWeb + sep)) throw Error('Invalid path')
    response.setHeader('Content-Type', scripts[extname(path)] || 'application/octet-stream')
    response.setHeader('Content-Security-Policy',
      "script-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; connect-src 'self'")
    response.end(readFileSync(path))
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = 'http://127.0.0.1:' + server.address().port
const profile = mkdtempSync(join(tmpdir(), 'deepseek-code-tab-'))
const browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore', windowsHide: true })
let socket

async function waitFor(action) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const result = await action()
    if (result) return result
    await pause(150)
  }
  throw Error('Timed out waiting for ' + action)
}

try {
  const port = await waitFor(() => {
    try { return readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] }
    catch { return false }
  })
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json')).json()
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl)
  const pending = new Map()
  const diagnostics = []
  let id = 0
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data)
    if (event.id) {
      const callback = pending.get(event.id)
      pending.delete(event.id)
      if (event.error) callback.reject(event.error)
      else callback.resolve(event.result)
    }
    if (event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded') {
      diagnostics.push(event.params)
    }
  })
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  const pageText = () => evaluate('document.body?.innerText || ""')
  const hasText = (text) => waitFor(async () => (await pageText()).includes(text))
  const click = (text) => evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(item =>
      item.getClientRects().length && !item.disabled && item.innerText.trim() === ${JSON.stringify(text)})
    if (!button) throw Error('Button missing: ' + ${JSON.stringify(text)})
    button.click()
  })()`)
  const setValue = (selector, value) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    if (!element) throw Error('Field missing: ' + ${JSON.stringify(selector)})
    const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype :
      element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, ${JSON.stringify(value)})
    element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })()`)
  const emitCode = (state) => evaluate(`window.emitCode(${JSON.stringify(state)})`)

  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1360, height: 840, deviceScaleFactor: 2, mobile: false,
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chat-demo:api-key', 'mock-key')
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    window.codeCalls = { configs: [], shows: [], hides: 0, trusts: 0, disconnects: 0 }
    window.emitCode = state => window.dispatchEvent(new CustomEvent('android-code-state', {
      detail: JSON.stringify(state),
    }))
    window.AndroidCodeHost = {
      connect(json) {
        const config = JSON.parse(json)
        window.codeCalls.configs.push(config)
        if (config.mode === 'managed') {
          window.emitCode({ status: 'verifyingHostKey', fingerprint: 'SHA256:singula-test' })
        } else {
          window.emitCode({ status: 'ready', url: 'http://127.0.0.1:3080/?token=native-only' })
        }
      },
      disconnect() {
        window.codeCalls.disconnects++
        window.emitCode({ status: 'idle' })
      },
      trustHostKey() {
        window.codeCalls.trusts++
        window.emitCode({ status: 'ready', url: 'http://127.0.0.1:4321/?token=native-only' })
      },
      show(json) { window.codeCalls.shows.push(JSON.parse(json)) },
      hide() { window.codeCalls.hides++ },
      gatewayRelaySave(value) { window.savedRelayPairing = value },
      gatewayRelaySaved() { return window.savedRelayPairing || '' },
    }
    let floating = false
    window.AndroidFloatingChat = {
      active: () => floating,
      open() { window.setFloating(true) },
      focusInput() {},
    }
    window.setFloating = open => {
      floating = open
      window.dispatchEvent(new CustomEvent('android-floating-chat', { detail: open ? 'open' : 'closed' }))
    }
  ` })
  await send('Page.navigate', { url: origin })
  try {
    await hasText('Singula')
    await waitFor(() => evaluate('!!document.querySelector("#chat-panel textarea")'))
    await setValue('#chat-panel textarea', 'Code 切换前的聊天草稿')
    await click('Code')
    await hasText('SSH 连接设置')
    assert.equal(await evaluate('window.codeCalls.configs.length'), 0, 'Blank saved credentials must not auto-connect')
    assert.equal(await evaluate('document.querySelectorAll("[data-testid=app-section-toggle]").length'), 1)
    assert.equal(await evaluate('document.querySelector("[data-testid=sider-brand] #code-tab") !== null'), true)
    assert.equal(await evaluate('document.querySelector("[data-testid=code-header] [role=status]")'), null)
    assert.equal(await evaluate('document.querySelector("[data-testid=code-connection-settings] [data-testid=code-connection-status]").textContent.includes("未连接")'), true)
    assert.equal(await evaluate('document.querySelector("#code-backend").value'), 'gateway')
    assert.equal(await evaluate('document.querySelector("#code-remote-port").value'), '8787')
    assert.equal(await evaluate('document.querySelector("#code-mode")'), null)
    await setValue('#code-backend', 'dsh')
    assert.equal(await evaluate('document.querySelector("#chat-panel textarea").value'), 'Code 切换前的聊天草稿')
    assert.equal(await evaluate('document.querySelector("#chat-panel").getClientRects().length'), 0)
    assert.equal(await evaluate('document.querySelector("#code-command").value'), 'dsh web --host 127.0.0.1 --port 0 --no-open')
    assert.equal(await evaluate('document.querySelector("#code-remote-port")'), null)

    await setValue('#code-host', 'example.test')
    await setValue('#code-username', 'singula')
    await setValue('#code-auth', 'key')
    await setValue('#code-private-key', '-----BEGIN PRIVATE KEY-----\nsecret-pem\n-----END PRIVATE KEY-----')
    await setValue('#code-passphrase', 'secret-passphrase')
    await click('连接')
    await hasText('SHA256:singula-test')
    assert.equal(await evaluate('localStorage.getItem("chat-demo:code-auto-connect")'), 'true')
    const managed = await evaluate('window.codeCalls.configs[0]')
    assert.equal(managed.host, 'example.test')
    assert.equal(managed.port, 22)
    assert.equal(managed.username, 'singula')
    assert.equal(managed.auth, 'key')
    assert.equal(managed.privateKey.includes('secret-pem'), true)
    assert.equal(managed.passphrase, 'secret-passphrase')
    assert.equal(managed.backend, 'dsh')
    assert.equal(managed.mode, 'managed')
    assert.equal(managed.command, 'dsh web --host 127.0.0.1 --port 0 --no-open')
    assert.equal(managed.remotePort, 3080)
    assert.equal(managed.remember, true)
    await waitFor(() => evaluate(`(() => {
      const saved = localStorage.getItem('chat-demo:code-config') || ''
      return saved.includes('example.test') && !saved.includes('secret-pem') && !saved.includes('secret-passphrase')
    })()`))
    assert.deepEqual(Object.keys(await evaluate('JSON.parse(localStorage.getItem("chat-demo:code-config"))')).sort(),
      ['auth', 'backend', 'command', 'host', 'mode', 'port', 'remotePort', 'username'])
    assert.equal(await evaluate('document.querySelector("#code-private-key").value'), '')
    assert.equal(await evaluate('document.querySelector("#code-passphrase").value'), '')

    await click('信任此主机密钥')
    await waitFor(() => evaluate('window.codeCalls.shows.length > 0 && !!document.querySelector("[data-testid=android-code-surface]")'))
    assert.equal(await evaluate('window.codeCalls.trusts'), 1)
    assert(!(await pageText()).includes('native-only'), 'The native local URL must never be rendered by React')
    const expectedBounds = await evaluate(`(() => {
      const rect = document.querySelector('[data-testid="android-code-surface"]').getBoundingClientRect()
      const scale = devicePixelRatio || 1
      return { x: Math.round(rect.left * scale), y: Math.round(rect.top * scale),
        width: Math.round(rect.width * scale), height: Math.round(rect.height * scale) }
    })()`)
    assert.deepEqual(await evaluate('window.codeCalls.shows.at(-1)'), expectedBounds)

    const hidesBeforeChat = await evaluate('window.codeCalls.hides')
    await click('聊天')
    await waitFor(() => evaluate(`window.codeCalls.hides > ${hidesBeforeChat}`))
    assert.equal(await evaluate('document.querySelector("#chat-panel textarea").value'), 'Code 切换前的聊天草稿')
    await click('Code')
    await waitFor(() => evaluate(`window.codeCalls.shows.length > 1`))
    await click('断开连接')
    await hasText('SSH 连接设置')
    assert.equal(await evaluate('localStorage.getItem("chat-demo:code-auto-connect")'), 'false')

    await setValue('#code-mode', 'attach')
    assert.equal(await evaluate('document.querySelector("#code-command")'), null)
    assert.equal(await evaluate('document.querySelector("#code-remote-port").value'), '3080')
    await setValue('#code-remote-port', '4040')
    await setValue('#code-token', 'secret-token')
    await setValue('#code-auth', 'password')
    await setValue('#code-password', 'secret-password')
    await click('连接')
    await waitFor(() => evaluate('window.codeCalls.configs.length === 2'))
    const attached = await evaluate('window.codeCalls.configs[1]')
    assert.equal(attached.mode, 'attach')
    assert.equal(attached.remotePort, 4040)
    assert.equal(attached.token, 'secret-token')
    assert.equal(attached.password, 'secret-password')
    assert.equal(attached.privateKey, '')
    assert.equal(attached.passphrase, '')
    assert(!(await evaluate('JSON.stringify(localStorage)')).includes('secret-token'))
    assert(!(await evaluate('JSON.stringify(localStorage)')).includes('secret-password'))

    await emitCode({ status: 'failed', message: 'mock connection failure' })
    await hasText('mock connection failure')
    await click('重试')
    await waitFor(() => evaluate('window.codeCalls.configs.length === 3'))
    assert.equal(await evaluate('window.codeCalls.configs[2].password'), '', 'Native secret reuse receives a blank password')
    assert.equal(await evaluate('window.codeCalls.configs[2].token'), '', 'Native secret reuse receives a blank token')

    const hidesBeforeFloating = await evaluate('window.codeCalls.hides')
    await evaluate('window.setFloating(true)')
    await waitFor(() => evaluate(`window.codeCalls.hides > ${hidesBeforeFloating}`))
    assert.equal(await evaluate('document.querySelector("#code-panel").getClientRects().length'), 0)
    assert.equal(await evaluate('document.querySelector("[role=tablist]")'), null)
    assert.equal(await evaluate('document.querySelector("#chat-panel textarea").value'), 'Code 切换前的聊天草稿')
    await evaluate('window.setFloating(false)')
    await waitFor(() => evaluate('document.querySelector("#chat-tab")?.getAttribute("aria-selected") === "true"'))

    await click('Code')
    await click('断开连接')
    await setValue('#code-backend', 'gatewayRelay')
    await hasText('Relay 连接设置')
    assert.equal(await evaluate('document.querySelector("#code-host")'), null)
    const publicKey = Buffer.from(Array.from({ length: 32 }, (_, index) => index + 1)).toString('base64')
    const pairing = 'sgr1.' + Buffer.from(JSON.stringify({
      v: 1, serverId: 'singula_browser_test', publicKey,
      endpoint: 'wss://relay.paseo.sh', token: 'relay-secret-token',
    })).toString('base64url')
    await evaluate(`(() => {
      window.relaySockets = []
      window.WebSocket = class MockRelaySocket {
        constructor(url) {
          this.url = url
          this.readyState = 0
          this.sent = []
          window.relaySockets.push(this)
        }
        send(data) { this.sent.push(data) }
        close(code = 1000, reason = '') {
          this.readyState = 3
          this.onclose?.({ code, reason })
        }
      }
    })()`)
    await setValue('#code-relay-offer', pairing)
    await click('连接')
    await waitFor(() => evaluate('window.savedRelayPairing?.startsWith("sgr1.") && window.relaySockets.length === 1'))
    assert.equal(await evaluate('window.savedRelayPairing'), pairing)
    assert.equal(await evaluate('window.relaySockets[0].url.includes("role=client")'), true)
    assert.equal(await evaluate('window.relaySockets[0].url.includes("v=2")'), true)
    assert(!(await evaluate('JSON.stringify(localStorage)')).includes('relay-secret-token'))
    assert(!(await evaluate('localStorage.getItem("chat-demo:code-config")')).includes('sgr1.'))
    await click('断开连接')
    await hasText('Relay 连接设置')
    console.log('PASS Chat/Code tabs, SSH secrets, Relay pairing storage/transport setup, retry, and floating Chat')
  } catch (error) {
    console.error(await pageText(), JSON.stringify(diagnostics).slice(0, 1600))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
}
