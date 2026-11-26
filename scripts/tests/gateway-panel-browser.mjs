import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const bundledWeb = resolve(process.argv[2])
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const pngBytes = Buffer.from(pngBase64, 'base64')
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
const profile = mkdtempSync(join(tmpdir(), 'deepseek-gateway-panel-'))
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
  const clickHistory = (id) => evaluate(`(() => {
    const button = document.querySelector('[data-testid="gateway-history-' + ${JSON.stringify(id)} + '"]')
    if (!button || button.disabled) throw Error('History session missing: ' + ${JSON.stringify(id)})
    button.click()
  })()`)
  const clickWorkspace = (name) => evaluate(`(() => {
    const button = document.querySelector('[data-testid="workspace-entry-' + ${JSON.stringify(name)} + '"]')
    if (!button || button.disabled) throw Error('Workspace entry missing: ' + ${JSON.stringify(name)})
    button.click()
  })()`)
  const clickMessageFile = (path) => evaluate(`(() => {
    const button = document.querySelector('[data-workspace-path="' + ${JSON.stringify(path)} + '"]')
    if (!button) throw Error('Message workspace file missing: ' + ${JSON.stringify(path)})
    button.click()
  })()`)
  const clickGatewayTab = (view) => evaluate(`(() => {
    const button = document.querySelector('[data-testid="gateway-' + ${JSON.stringify(view)} + '-tab"]')
    if (!button || button.disabled) throw Error('Gateway tab missing: ' + ${JSON.stringify(view)})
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
  const emitGateway = (message) => evaluate(`window.emitGateway(${JSON.stringify(message)})`)

  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1360, height: 840, deviceScaleFactor: 2, mobile: false,
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chat-demo:api-key', 'mock-key')
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    window.codeCalls = { configs: [], connects: [], commands: [], disconnects: 0 }
    window.downloadBlobs = []
    const createObjectURL = URL.createObjectURL.bind(URL)
    URL.createObjectURL = blob => {
      window.downloadBlobs.push(blob)
      return createObjectURL(blob)
    }
    window.emitGateway = message => window.dispatchEvent(new CustomEvent('android-gateway-event', {
      detail: JSON.stringify(message),
    }))
    window.AndroidCodeHost = {
      connect(json) {
        const config = JSON.parse(json)
        window.codeCalls.configs.push(config)
        window.dispatchEvent(new CustomEvent('android-code-state', {
          detail: JSON.stringify({ status: 'ready', url: 'http://127.0.0.1:8787/?token=native-only' }),
        }))
      },
      disconnect() {
        window.codeCalls.disconnects++
        window.dispatchEvent(new CustomEvent('android-code-state', { detail: JSON.stringify({ status: 'idle' }) }))
      },
      trustHostKey() {},
      show() { throw Error('Gateway must not create a native DSH surface') },
      hide() {},
      gatewayConnect(json) { window.codeCalls.connects.push(JSON.parse(json)) },
      gatewayCommand(json) {
        const command = JSON.parse(json)
        window.codeCalls.commands.push(command)
        if (command.type === 'agents/list') {
          window.emitGateway({ type: 'agents/list/result', agents: [
            { id: 'other-harness', models: [] },
            { id: 'codex', models: [{ id: 'codex-mini', displayName: 'Codex Mini' }] },
            { id: 'kimi', models: [{ id: 'kimi-k2', displayName: 'Kimi K2' }] },
            { id: 'claude', models: [{ id: 'claude-sonnet', displayName: 'Claude Sonnet' }] },
          ] })
        } else if (command.type === 'sessions/list') {
          const requests = window.codeCalls.commands.filter(item => item.type === 'sessions/list' &&
            item.agent === command.agent).length
          if (command.agent === 'codex' && requests === 1) {
            window.emitGateway({ type: 'error', code: 'history_unavailable', message: 'History list failed.' })
          } else if (command.agent === 'codex') {
            window.emitGateway({ type: 'sessions/list/result', agent: 'codex', sessions: [
              { id: 'native-1', preview: '修复登录问题', name: '登录修复', cwd: '/workspace/demo',
                updatedAt: '2026-11-20T10:00:00Z' },
              { id: 'native-latest', preview: '最新项目进展', name: 'Alpha 最新', cwd: '/workspace/alpha',
                updatedAt: '2026-11-22T10:00:00Z' },
              { id: 'native-old', preview: '旧登录讨论', name: '旧登录', cwd: '/workspace/demo',
                updatedAt: '2026-11-18T10:00:00Z' },
              { id: 'native-error', preview: '无法读取的历史', name: '历史错误', cwd: '/workspace/error',
                updatedAt: '2026-11-19T10:00:00Z' },
            ] })
          } else if (command.agent === 'kimi') {
            window.emitGateway({ type: 'sessions/list/result', agent: 'kimi', sessions: [
              { id: 'kimi-native-1', preview: 'Kimi 历史预览', name: 'Kimi 历史', cwd: '/workspace/kimi',
                updatedAt: '2026-11-23T10:00:00Z' },
            ] })
          } else if (command.agent === 'claude') {
            window.emitGateway({ type: 'sessions/list/result', agent: 'claude', sessions: [
              { id: 'claude-native-1', preview: 'Claude 历史预览', name: 'Claude 历史', cwd: '/workspace/claude',
                updatedAt: '2026-11-24T10:00:00Z' },
            ] })
          } else {
            window.emitGateway({ type: 'sessions/list/result', agent: command.agent, sessions: [] })
          }
        } else if (command.type === 'session/create') {
          const sessionNumber = window.codeCalls.commands.filter(item => item.type === 'session/create').length
          window.emitGateway({ type: 'session/created', sessionId: 'gateway-session-' + sessionNumber,
            nativeSessionId: command.resume || 'native-' + sessionNumber })
        } else if (command.type === 'session/history') {
          if (command.nativeSessionId === 'native-error') {
            window.emitGateway({ type: 'error', code: 'history_failed', message: 'History backfill failed.' })
          }
        } else if (command.type === 'session/prompt') {
          if (command.text === '触发无效会话') {
            window.emitGateway({ type: 'error', code: 'invalid_session', message: 'Unknown or disposed session.' })
          } else {
            window.emitGateway({ type: 'session/prompt/result', sessionId: command.sessionId,
              accepted: true, status: 'accepted' })
          }
        } else if (command.type === 'session/abort') {
          window.emitGateway({ type: 'session/abort/result', sessionId: command.sessionId,
            accepted: true, status: 'accepted' })
        } else if (command.type === 'workspace/list') {
          if (command.path === 'denied') {
            window.emitGateway({ type: 'error', code: 'workspace_list_failed', message: 'Workspace list failed.' })
          } else if (command.path === 'docs') {
            window.emitGateway({ type: 'workspace/list/result', entries: [
              { name: 'notes.txt', relativePath: 'docs/notes.txt', type: 'file', size: 5, mtime: 1763800000 },
            ] })
          } else {
            window.emitGateway({ type: 'workspace/list/result', entries: [
              { name: 'docs', relativePath: 'docs', type: 'directory', size: 0, mtime: 1763800000 },
              { name: 'denied', relativePath: 'denied', type: 'directory', size: 0, mtime: 1763800000 },
              { name: 'README.md', relativePath: 'README.md', type: 'file', size: 23, mtime: 1763800000 },
              { name: 'pixel.png', relativePath: 'pixel.png', type: 'file', size: ${pngBytes.length}, mtime: 1763800000 },
              { name: 'broken.txt', relativePath: 'broken.txt', type: 'file', size: 0, mtime: 1763800000 },
            ] })
          }
        } else if (command.type === 'workspace/read') {
          if (command.path === 'broken.txt') {
            window.emitGateway({ type: 'error', code: 'workspace_read_failed', message: 'Workspace read failed.' })
          } else if (command.path === 'pixel.png' || command.path === 'docs/pixel.png') {
            window.emitGateway({ type: 'workspace/read/result', relativePath: command.path, name: 'pixel.png',
              mime: 'image/png', size: ${pngBytes.length}, base64: ${JSON.stringify(pngBase64)} })
          } else {
            window.emitGateway({ type: 'workspace/read/result', relativePath: command.path, name: command.path.split('/').at(-1),
              mime: command.path.endsWith('.md') ? 'text/markdown' : 'text/plain', size: 23,
              text: command.path === 'README.md' ? '# Demo\\nHello workspace.' : 'Notes.' })
          }
        } else if (command.type === 'workspace/write') {
          window.emitGateway({ type: 'workspace/write/result', relativePath: command.path,
            name: command.path.split('/').at(-1), mime: 'text/x-python',
            size: atob(command.base64).length })
        } else if (command.type === 'session/dispose') {
          window.emitGateway({ type: 'session/disposed', sessionId: command.sessionId })
        }
      },
    }
    let floating = false
    window.AndroidFloatingChat = {
      active: () => floating,
      open() { floating = true },
      focusInput() {},
    }
  ` })
  await send('Page.navigate', { url: origin })
  try {
    await waitFor(() => evaluate('!!document.querySelector("#chat-panel textarea")'))
    await click('Code')
    await hasText('SSH 连接设置')
    assert.equal(await evaluate('document.querySelector("#code-backend").value'), 'gateway')
    assert.equal(await evaluate('document.querySelector("#code-remote-port").value'), '8787')
    assert.equal(await evaluate('document.querySelector("#code-mode")'), null)
    assert.equal(await evaluate('document.querySelector("#code-command")'), null)

    await setValue('#code-host', 'gateway.test')
    await setValue('#code-username', 'singula')
    await setValue('#code-token', 'secret-gateway-token')
    await click('连接')
    await waitFor(() => evaluate('window.codeCalls.connects.length === 1 && !!document.querySelector("#gateway-agent")'))
    const ssh = await evaluate('window.codeCalls.configs[0]')
    assert.equal(ssh.backend, 'gateway')
    assert.equal(ssh.mode, 'attach')
    assert.equal(ssh.remotePort, 8787)
    assert.equal(ssh.token, 'secret-gateway-token')
    assert.deepEqual(await evaluate('window.codeCalls.connects[0]'), { port: 8787, token: 'secret-gateway-token' })
    assert.equal(await evaluate('window.codeCalls.commands[0].type'), 'agents/list')
    assert.deepEqual(await evaluate('[...document.querySelector("#gateway-agent").options].map(item => item.value)'), [
      'other-harness', 'codex', 'kimi', 'claude',
    ])
    assert.equal(await evaluate('document.querySelector("[data-testid=android-code-surface]")'), null)
    assert(!(await pageText()).includes('native-only'), 'Native URLs and tokens must not enter the gateway DOM')
    assert(!(await pageText()).includes('secret-gateway-token'))
    await waitFor(() => evaluate(`(() => {
      const saved = localStorage.getItem('chat-demo:code-config') || ''
      return saved.includes('"backend":"gateway"') && saved.includes('gateway.test') && !saved.includes('secret-gateway-token')
    })()`))

    await setValue('#gateway-agent', 'codex')
    await setValue('#gateway-cwd', '/workspace/demo')
    await setValue('#gateway-model', 'codex-mini')
    await click('加载')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-prompt")'))
    assert.deepEqual(await evaluate('window.codeCalls.commands[1]'), {
      type: 'session/create', agent: 'codex', cwd: '/workspace/demo', model: 'codex-mini',
    })

    await setValue('#gateway-prompt', '请修复测试')
    await click('发送')
    assert.deepEqual(await evaluate('window.codeCalls.commands[2]'), {
      type: 'session/prompt', sessionId: 'gateway-session-1', text: '请修复测试',
    })
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'text_delta', text: '你好，', messageId: 'answer-1' } })
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'text_delta', text: '世界', messageId: 'answer-1' } })
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'tool_call_started', callId: 'call-1', tool: 'bash' } })
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'tool_call_ended', callId: 'call-1', result: 'ok' } })
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'turn_ended', outcome: { kind: 'completed' } } })
    await hasText('你好，世界')
    await hasText('调用工具：bash · 完成')
    await hasText('本轮结束：completed')

    await setValue('#gateway-prompt', '等待')
    await click('发送')
    await click('中止')
    assert.deepEqual(await evaluate('window.codeCalls.commands[4]'), {
      type: 'session/abort', sessionId: 'gateway-session-1',
    })
    await hasText('已中止本轮运行')

    await setValue('#gateway-prompt', '模拟模型失败')
    await click('发送')
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1', event: {
      kind: 'turn_ended', outcome: {
        kind: 'failed', error: 'OAR model error', message: 'Model stream failed.', detail: 'Provider detail.',
      },
    } })
    await hasText('模型本轮运行失败')
    await hasText('OAR model error')
    await hasText('Model stream failed.')
    await hasText('Provider detail.')
    await setValue('#gateway-prompt', '失败后继续')
    assert.equal(await evaluate('document.querySelector("#gateway-prompt").form.querySelector("button[type=submit]").disabled'), false)
    await click('发送')
    assert.equal(await evaluate('window.codeCalls.commands.at(-1).text'), '失败后继续')
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'turn_ended', outcome: { kind: 'completed' } } })

    await click('项目文件')
    await hasText('README.md')
    await hasText('23 B')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'workspace/list', sessionId: 'gateway-session-1', path: '.',
    })
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-parent]").disabled'), true)
    await setValue('#workspace-upload-path', 'uploads')
    await evaluate(`(() => {
      const input = document.querySelector('[data-testid="workspace-upload-input"]')
      const transfer = new DataTransfer()
      transfer.items.add(new File(['print("hello")\\n'], 'hello.py', { type: 'text/x-python' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await hasText('已上传：uploads/hello.py')
    const uploaded = await evaluate('window.codeCalls.commands.find(item => item.type === "workspace/write")')
    assert.equal(uploaded.path, 'uploads/hello.py')
    assert.equal(Buffer.from(uploaded.base64, 'base64').toString(), 'print("hello")\n')
    await click('上级目录')
    await hasText('README.md')
    await clickWorkspace('docs')
    await hasText('notes.txt')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'workspace/list', sessionId: 'gateway-session-1', path: 'docs',
    })
    await click('上级目录')
    await hasText('README.md')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'workspace/list', sessionId: 'gateway-session-1', path: '.',
    })

    await clickWorkspace('README.md')
    await hasText('# Demo')
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-preview] pre").textContent'),
      '# Demo\nHello workspace.')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'workspace/read', sessionId: 'gateway-session-1', path: 'README.md',
    })
    await click('下载')
    await waitFor(() => evaluate('window.downloadBlobs.length === 1'))
    assert.equal(await evaluate('window.downloadBlobs[0].text()'), '# Demo\nHello workspace.')
    assert.equal(await evaluate('window.downloadBlobs[0].type'), 'text/markdown')

    await clickWorkspace('pixel.png')
    await waitFor(() => evaluate('document.querySelector("[data-testid=workspace-preview] img")?.naturalWidth === 1'))
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-preview] img").src'),
      'data:image/png;base64,' + pngBase64)
    await click('下载')
    await waitFor(() => evaluate('window.downloadBlobs.length === 2'))
    assert.equal(await evaluate('window.downloadBlobs[1].type'), 'image/png')
    assert.deepEqual(await evaluate(`(async () =>
      Array.from(new Uint8Array(await window.downloadBlobs[1].arrayBuffer())))()`), Array.from(pngBytes))

    await clickWorkspace('broken.txt')
    await hasText('Workspace read failed.')
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-error]").textContent'),
      'Workspace read failed.')
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-preview]")'), null)
    await clickWorkspace('denied')
    await hasText('Workspace list failed.')
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-error]").textContent'),
      'Workspace list failed.')
    await click('上级目录')
    await hasText('README.md')
    await click('返回对话')
    assert.equal(await evaluate('document.querySelector("#gateway-prompt") !== null'), true)
    await hasText('你好，世界')
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1',
      event: { kind: 'text_delta', text: Array.from({ length: 80 }, (_, index) => '长消息 ' + index).join('\\n') } })
    await waitFor(() => evaluate(`(() => {
      const scroll = document.querySelector('[role="log"]')
      return scroll && scroll.scrollHeight > scroll.clientHeight
    })()`))
    await evaluate(`(() => {
      const scroll = document.querySelector('[role="log"]')
      scroll.scrollTop = 0
      document.querySelector('[data-testid="gateway-scroll-bottom"]').click()
    })()`)
    await waitFor(() => evaluate(`(() => {
      const scroll = document.querySelector('[role="log"]')
      return Math.abs(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop) < 2
    })()`))
    await emitGateway({ type: 'session/event', sessionId: 'gateway-session-1', event: {
      kind: 'text_delta', text: '图片在这里：![演示](/workspace/demo/pixel.png)',
    } })
    await clickMessageFile('pixel.png')
    await waitFor(() => evaluate('document.querySelector("[data-testid=workspace-preview] img")?.naturalWidth === 1'))
    await click('返回对话')

    await click('聊天')
    assert.equal(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/dispose").length'), 0)
    await click('Code')
    await hasText('你好，世界')
    assert.equal(await evaluate('document.querySelector("#gateway-prompt") !== null'), true)

    await setValue('#gateway-prompt', '触发无效会话')
    await click('发送')
    await hasText('Unknown or disposed session.')
    assert.equal(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/prompt").at(-1).sessionId'),
      'gateway-session-1')

    await click('结束会话并返回')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'session/dispose', sessionId: 'gateway-session-1',
    })
    await hasText('会话已结束')

    await clickGatewayTab('history')
    await hasText('History list failed.')
    assert.equal(await evaluate('document.querySelector("#gateway-agent")'), null)
    await clickGatewayTab('new')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))
    assert.equal(await evaluate('document.querySelector("#gateway-cwd").tagName'), 'INPUT')
    await clickGatewayTab('history')
    await hasText('登录修复')
    await hasText('修复登录问题')
    await hasText('/workspace/demo')
    assert((await pageText()).includes('2026'), 'History must show the updated time')
    assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-project-cwd]")].map(item => item.dataset.projectCwd)'), [
      '/workspace/alpha', '/workspace/demo', '/workspace/error',
    ])
    assert.deepEqual(await evaluate(`[...document.querySelector('[data-project-cwd="/workspace/demo"]')
      .querySelectorAll('[data-testid^="gateway-history-"]')].map(item => item.dataset.testid)`), [
      'gateway-history-native-1', 'gateway-history-native-old',
    ])

    await clickGatewayTab('new')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))
    assert.equal(await evaluate('document.querySelector("#gateway-cwd").tagName'), 'SELECT')
    assert.equal(await evaluate('document.querySelector("#gateway-cwd").value'), '/workspace/demo')
    assert.deepEqual(await evaluate('[...document.querySelector("#gateway-cwd").options].map(item => item.value)'), [
      '/workspace/alpha', '/workspace/demo', '/workspace/error',
    ])
    await clickGatewayTab('history')
    await hasText('Alpha 最新')
    await clickHistory('native-1')
    await waitFor(() => evaluate('window.codeCalls.commands.at(-1)?.type === "session/history"'))
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'session/history', agent: 'codex', nativeSessionId: 'native-1',
    })
    assert.equal(await evaluate('document.querySelector("#gateway-prompt").disabled'), true)
    assert(!(await pageText()).includes('历史回答'), 'History must not be shown before the backfill response')
    await emitGateway({ type: 'session/history/result', agent: 'codex', nativeSessionId: 'native-1', entries: [
      { role: 'user', text: '历史问题' },
      { role: 'assistant', text: '历史回答' },
    ] })
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").at(-1)'), {
      type: 'session/create', agent: 'codex', cwd: '/workspace/demo', resume: 'native-1', model: 'codex-mini',
    })
    await hasText('历史问题')
    await hasText('历史回答')
    await waitFor(() => evaluate('!document.querySelector("#gateway-prompt").disabled'))
    await click('项目文件')
    await hasText('README.md')
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-preview]")'), null)
    assert.equal(await evaluate('document.querySelector("[data-testid=workspace-browser] code").textContent'), '.')
    await click('返回对话')
    await setValue('#gateway-prompt', '继续修复')
    await click('发送')
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/prompt").at(-1)'), {
      type: 'session/prompt', sessionId: 'gateway-session-2', text: '继续修复',
    })
    await hasText('继续修复')
    await hasText('历史回答')
    await click('结束会话并返回')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))
    assert.equal(await evaluate('document.querySelector("#gateway-cwd").value'), '/workspace/demo')

    await clickGatewayTab('history')
    await hasText('历史错误')
    await clickHistory('native-error')
    await hasText('History backfill failed.')
    assert.equal(await evaluate('document.querySelector("#gateway-prompt").disabled'), true)
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'session/history', agent: 'codex', nativeSessionId: 'native-error',
    })
    const disposeCount = await evaluate('window.codeCalls.commands.filter(item => item.type === "session/dispose").length')
    await click('返回新建')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))
    assert.equal(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/dispose").length'), disposeCount)

    await clickGatewayTab('history')
    await clickHistory('native-error')
    await hasText('History backfill failed.')
    await click('忽略历史并恢复')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-prompt") && !document.querySelector("#gateway-prompt").disabled'))
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").at(-1)'), {
      type: 'session/create', agent: 'codex', cwd: '/workspace/error', resume: 'native-error', model: 'codex-mini',
    })
    await setValue('#gateway-prompt', '忽略历史后继续')
    await click('发送')
    assert.equal(await evaluate('window.codeCalls.commands.at(-1).text'), '忽略历史后继续')
    await click('结束会话并返回')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))
    await click('加载')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-prompt") && !document.querySelector("#gateway-prompt").disabled'))
    const newAfterHistoryError = await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").at(-1)')
    assert.equal(newAfterHistoryError.resume, undefined)
    assert.equal(newAfterHistoryError.agent, 'codex')
    await click('结束会话并返回')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))

    await setValue('#gateway-agent', 'kimi')
    await waitFor(() => evaluate('document.querySelector("#gateway-cwd")?.tagName === "INPUT"'))
    assert.equal(await evaluate('document.querySelector("#gateway-model").value'), '')
    await setValue('#gateway-model', 'kimi-k2')
    await emitGateway({ type: 'sessions/list/result', agent: 'codex', sessions: [
      { id: 'native-stale', preview: '不应泄漏', name: 'Codex 陈旧历史', cwd: '/workspace/stale', updatedAt: 1 },
    ] })
    await clickGatewayTab('history')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), { type: 'sessions/list', agent: 'kimi' })
    await hasText('Kimi 历史')
    await hasText('Kimi 历史预览')
    assert(!(await pageText()).includes('登录修复'), 'Codex history must not appear in the Kimi list')
    assert(!(await pageText()).includes('Codex 陈旧历史'), 'Stale Codex responses must be ignored')
    assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-project-cwd]")].map(item => item.dataset.projectCwd)'), [
      '/workspace/kimi',
    ])

    await clickHistory('kimi-native-1')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'session/history', agent: 'kimi', nativeSessionId: 'kimi-native-1',
    })
    await emitGateway({ type: 'session/history/result', agent: 'codex', nativeSessionId: 'kimi-native-1', entries: [
      { role: 'assistant', text: '错误的 Codex 回填' },
    ] })
    assert(!(await pageText()).includes('错误的 Codex 回填'))
    assert.equal(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").length'), 4)
    await emitGateway({ type: 'session/history/result', agent: 'kimi', nativeSessionId: 'kimi-native-1', entries: [
      { role: 'user', text: 'Kimi 历史问题' },
      { role: 'assistant', text: 'Kimi 历史回答' },
    ] })
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").at(-1)'), {
      type: 'session/create', agent: 'kimi', cwd: '/workspace/kimi', resume: 'kimi-native-1', model: 'kimi-k2',
    })
    await hasText('Kimi 历史问题')
    await hasText('Kimi 历史回答')
    await waitFor(() => evaluate('!document.querySelector("#gateway-prompt").disabled'))
    await setValue('#gateway-prompt', 'Kimi 继续处理')
    await click('发送')
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/prompt").at(-1)'), {
      type: 'session/prompt', sessionId: 'gateway-session-5', text: 'Kimi 继续处理',
    })
    await hasText('Kimi 继续处理')
    await click('结束会话并返回')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))

    await setValue('#gateway-agent', 'claude')
    await waitFor(() => evaluate('document.querySelector("#gateway-cwd")?.tagName === "INPUT"'))
    assert.equal(await evaluate('document.querySelector("#gateway-model").value'), '')
    await setValue('#gateway-model', 'claude-sonnet')
    await clickGatewayTab('history')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), { type: 'sessions/list', agent: 'claude' })
    await hasText('Claude 历史')
    await hasText('Claude 历史预览')
    assert(!(await pageText()).includes('登录修复'), 'Codex history must not appear in the Claude list')
    assert(!(await pageText()).includes('Kimi 历史'), 'Kimi history must not appear in the Claude list')
    assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-project-cwd]")].map(item => item.dataset.projectCwd)'), [
      '/workspace/claude',
    ])

    await clickHistory('claude-native-1')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), {
      type: 'session/history', agent: 'claude', nativeSessionId: 'claude-native-1',
    })
    await emitGateway({ type: 'session/history/result', agent: 'kimi', nativeSessionId: 'claude-native-1', entries: [
      { role: 'assistant', text: '错误的 Kimi 回填' },
    ] })
    assert(!(await pageText()).includes('错误的 Kimi 回填'))
    assert.equal(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").length'), 5)
    await emitGateway({ type: 'session/history/result', agent: 'claude', nativeSessionId: 'claude-native-1', entries: [
      { role: 'user', text: 'Claude 历史问题' },
      { role: 'assistant', text: 'Claude 历史回答' },
    ] })
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/create").at(-1)'), {
      type: 'session/create', agent: 'claude', cwd: '/workspace/claude', resume: 'claude-native-1', model: 'claude-sonnet',
    })
    await hasText('Claude 历史问题')
    await hasText('Claude 历史回答')
    await waitFor(() => evaluate('!document.querySelector("#gateway-prompt").disabled'))
    await setValue('#gateway-prompt', 'Claude 继续处理')
    await click('发送')
    assert.deepEqual(await evaluate('window.codeCalls.commands.filter(item => item.type === "session/prompt").at(-1)'), {
      type: 'session/prompt', sessionId: 'gateway-session-6', text: 'Claude 继续处理',
    })
    await hasText('Claude 继续处理')
    await click('结束会话并返回')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-agent")'))

    await setValue('#gateway-agent', 'codex')
    await clickGatewayTab('history')
    await hasText('登录修复')
    assert(!(await pageText()).includes('Kimi 历史'), 'Kimi history must not appear after switching back to Codex')
    assert(!(await pageText()).includes('Claude 历史'), 'Claude history must not appear after switching back to Codex')
    assert.deepEqual(await evaluate('window.codeCalls.commands.at(-1)'), { type: 'sessions/list', agent: 'codex' })
    console.log('PASS Codex/Kimi/Claude selection, isolated grouped history, agent-scoped resume/backfill/prompt, ignore-history recovery, and unlocked sending')
  } catch (error) {
    console.error(await pageText(), JSON.stringify(diagnostics).slice(0, 1600))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
}
