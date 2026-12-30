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
      item.getClientRects().length && !item.disabled &&
      (item.innerText.trim() === ${JSON.stringify(text)} || item.getAttribute('aria-label') === ${JSON.stringify(text)}))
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
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1360, height: 840, deviceScaleFactor: 2, mobile: false,
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chat-demo:api-key', 'mock-key')
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    localStorage.setItem('chat-demo:folder:default:chat-demo:api-key', 'mock-key')
    localStorage.setItem('chat-demo:code-config', '{"host":"legacy-test-host"}')
    window.legacyCalls = 0
    window.AndroidCodeHost = new Proxy({}, { get() { window.legacyCalls++; return () => {} } })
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
    const checkChatOnly = async () => {
      assert.equal(await evaluate(`document.querySelectorAll('#code-panel,#code-tab,#chat-tab,#gateway-agent,#code-relay-offer,[id$="-code-tab"]').length`), 0)
      assert.equal(await evaluate(`[...document.querySelectorAll('button')].some(el => el.innerText.trim() === 'Code')`), false)
      assert.equal(await evaluate('window.legacyCalls'), 0)
      assert.match(await evaluate('localStorage.getItem("chat-demo:code-config")'), /legacy-test-host/)
    }
    await checkChatOnly()
    await setValue('#chat-panel textarea', '保留这条草稿')
    await click('设置')
    await hasText('模型与 API')
    await checkChatOnly()
    await click('关闭')
    await send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 830, deviceScaleFactor: 2, mobile: true,
    })
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=mobile-title]")'))
    await checkChatOnly()
    await evaluate('window.setFloating(true)')
    await waitFor(() => evaluate('!document.querySelector("[data-testid=mobile-title]")'))
    await checkChatOnly()
    await evaluate('window.setFloating(false)')
    await waitFor(() => evaluate('!!document.querySelector("[data-testid=mobile-title]")'))
    assert.equal(await evaluate('document.querySelector("#chat-panel textarea").value'), '保留这条草稿')
    console.log('PASS chat-only desktop, settings, mobile, floating chat, draft and retained legacy state')
    const { checkAndroidVoice } = await import('./android-voice.mjs')
    await checkAndroidVoice({ send, evaluate, waitFor, click, hasText, setValue })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.permissions = []
      window.AndroidPhoneTools = {
        state: () => '{}', setEnabled() {},
        replyNotificationsEnabled: () => permissions.includes('notifications'),
        requestNotifications() { permissions.push('notifications'); window.dispatchEvent(new Event('focus')) },
        openBackgroundSettings() { permissions.push('battery') }
      }
    ` })
    await send('Emulation.setDeviceMetricsOverride', {width:320,height:620,deviceScaleFactor:1,mobile:true})
    await send('Page.reload')
    await hasText('允许后台活动')
    assert.deepEqual(await evaluate('permissions'),[])
    assert(await evaluate(`[...document.querySelectorAll('[role=dialog]')].every(e =>
      e.getBoundingClientRect().height <= innerHeight && e.scrollWidth <= e.clientWidth)`))
    await click('暂时跳过')
    await waitFor(() => evaluate('!document.querySelector("[role=dialog]")'))
    await send('Page.reload')
    await waitFor(() => evaluate("!!window.permissions && !!document.querySelector('#chat-panel textarea')"))
    await pause(300)
    assert.equal(await evaluate('!!document.querySelector("[role=dialog]")'),false)
    await click('打开边栏')
    await hasText('设置')
    await click('设置')
    await hasText('手机工具')
    await click('手机工具')
    await hasText('后台接收回复')
    await click('后台接收回复')
    await hasText('允许后台活动')
    await click('开启通知')
    await hasText('已开启 · 管理通知')
    await click('打开应用信息')
    assert.deepEqual(await evaluate('permissions'),['notifications','battery'])
    await click('完成')
    await waitFor(() => evaluate("document.querySelectorAll('[role=dialog]').length === 1"))
    console.log('PASS first-launch reply guide, skip, reopen, permission refresh and app settings')
  } catch (error) {
    console.error(await pageText(), JSON.stringify(diagnostics).slice(0, 1600))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
}
