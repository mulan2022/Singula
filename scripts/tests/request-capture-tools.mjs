import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const bundledWeb = resolve(process.argv[2] || 'dist')
const scripts = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((request, response) => {
  const name = new URL(request.url, 'http://127.0.0.1').pathname
  const path = resolve(bundledWeb, '.' + (name === '/' ? '/index.html' : name))
  try {
    if (!path.startsWith(bundledWeb + sep)) throw Error('Invalid path')
    response.setHeader('Content-Type', scripts[extname(path)] || 'application/octet-stream')
    if (request.headers['sec-fetch-dest'] !== 'worker') response.setHeader('Content-Security-Policy',
      "script-src 'self'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'none'; connect-src 'self' https://api.deepseek.com https://cn-beijing.maas.qianwenaiapi.com")
    response.end(readFileSync(path))
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = 'http://127.0.0.1:' + server.address().port
const profile = mkdtempSync(join(tmpdir(), 'deepseek-smoke-'))
const browser = spawn(process.env.BROWSER_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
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
  const requests = []
  const rawRequests = []
  const localRequests = []
  const diagnostics = []
  let id = 0
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const sse = (title, answer) => [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(0, 2) } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(2) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', title }, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 4 } },
    { type: 'message_stop' },
  ].map((data) => 'event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n').join('')

  const events = (frames) => frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('')
  let imageResponse
  let sandboxCase = false
  let discoveryCase = false
  let codeCase
  const imageRequests = []
  const transform = (body) => {
    requests.push(body)
    const user = body.messages.at(-1)
    if (codeCase) {
      if (user.content[0]?.type === 'tool_result') return sse('代码模式', '完成组合测试' + codeCase.id)
      return events([
        { type: 'message_start', message: {} },
        { type: 'content_block_start', index: 0, content_block: {
          type: 'tool_use', id: codeCase.id, name: 'code_mode', input: {code: codeCase.code},
        } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        { type: 'message_stop' },
      ])
    }
    if (discoveryCase) {
      const id = user.content[0]?.tool_use_id
      if (id === 'make') return sse('工具检索', '已完成按需加载测试')
      const create = { name: 'create_spreadsheet', input: { filename: '检索测试', rows_json: '[["x"],[42]]' } }
      const calls = id === 'discover' ? [{ ...create, id: 'make' }] : [
        { id: 'discover', name: 'tool_search', input: { query: '制作 Excel 表格' } },
        { ...create, id: 'premature' },
      ]
      return events([
        { type: 'message_start', message: {} },
        ...calls.flatMap((call, index) => [
          { type: 'content_block_start', index, content_block: { type: 'tool_use', ...call } },
          { type: 'content_block_stop', index },
        ]),
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        { type: 'message_stop' },
      ])
    }
    if (sandboxCase) {
      if (user.content[0]?.type === 'tool_result' && !(sandboxCase === 'duplicate' && user.content[0].tool_use_id === 'linux-1')) {
        return sse('本机执行', '本机测试回复' + sandboxCase)
      }
      return events([
        { type: 'message_start', message: {} },
        { type: 'content_block_start', index: 0, content_block: {
          type: 'tool_use', id: user.content[0]?.type === 'tool_result' ? 'linux-2' : 'linux-1', name: 'linux_run', input: {
            lang: 'python', code: 'print(6*7)', filename: '计算结果.txt',
          },
        } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        { type: 'message_stop' },
      ])
    }
    if (imageResponse) {
      if (user.content[0]?.type === 'tool_result') { return sse('生图回归', '生图检查完成') }
      return events([
        { type: 'message_start', message: {} },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '图片前的介绍' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: {
          type: 'tool_use', id: 'image-1', name: 'generate_image', input: { filename: '测试图', prompt: 'a blue square' },
        } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        { type: 'message_stop' },
      ])
    }
    // Both built-in web tools select the extended protocol. safety_check is optional.
    const extended = ['deepseek_web_search','deepseek_read_url'].every(name =>
      body.tools.some(tool => tool.name === name && tool.type === name))
    if (!extended) return sse('', '请求丢失内置联网工具')
    if (user.content[0]?.type === 'tool_result') {
      if (user.content.some(block => block.type === 'tool_result' && typeof block.content !== 'string')) {
        return { rejection: JSON.stringify({ error: { message: "messages.76: only text content is supported in tool_result blocks with deepseek_web_search, deepseek_read_url, safety_check or title yet" } }) }
      }
      return sse('截图回归', '收到了游戏画面')
    }
    return events([
      { type: 'message_start', message: {} },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '先拿到截图', signature: 'mock-signature' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'shot-1', name: 'phone_capture', input: {} } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'plan-1', name: 'phone_heartbeat', input: { mode: 'interval', value: '1' } } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ])
  }
  socket.addEventListener('message', async ({ data }) => {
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
    if (event.method !== 'Fetch.requestPaused') return
    const { request, requestId } = event.params
    const web = request.url.startsWith('https://api.deepseek.com/v1/tools/')
    if (web || request.url.endsWith('/multimodal-generation/generation')) {
      const preflight = request.method === 'OPTIONS'
      if (!preflight && !web) { imageRequests.push(JSON.parse(request.postData)) }
      const payload = preflight ? null : !web ? imageResponse.body : request.url.endsWith('/search')
        ? { results: ['a', 'b'].map(id => ({ url: 'https://example.org/' + id })) }
        : { title: JSON.parse(request.postData).url.slice(-1), content: 'example' }
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: preflight ? 204 : web ? 200 : imageResponse.status,
        responseHeaders: Object.entries({
          'content-type': 'application/json',
          'access-control-allow-origin': origin,
          'access-control-allow-headers': 'authorization,content-type',
          'access-control-allow-methods': 'POST,OPTIONS',
        }).map(([name, value]) => ({ name, value })),
        body: preflight ? undefined : Buffer.from(JSON.stringify(payload)).toString('base64'),
      })
      return
    }
    const initial = request.method === 'OPTIONS'
    let content
    if (!initial) {
      const body = JSON.parse(request.postData)
      rawRequests.push(request.postData)
      content = transform(body)
    }
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: initial ? 204 : content.rejection ? 400 : 200,
      responseHeaders: Object.entries({
        'content-type': 'text/event-stream',
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'content-type,x-api-key,anthropic-version,anthropic-beta',
        'access-control-allow-methods': 'POST,OPTIONS',
      }).map(([name, value]) => ({ name, value })),
      body: initial ? undefined : Buffer.from(content.rejection ?? content).toString('base64'),
    })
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
    const b = [...document.querySelectorAll('button')].find(x =>
      x.getClientRects().length && !x.disabled &&
      (x.innerText.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}));
    if (!b) throw Error('Button missing: ' + ${JSON.stringify(text)}); b.click()
  })()`)
  const waitForButton = (text) => waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(
    b => b.getClientRects().length && !b.disabled &&
      (b.innerText.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)}))`))
  const type = async (text) => {
    await hasText('默认文件夹')
    await waitFor(() => evaluate('!!document.querySelector("textarea")'))
    await evaluate(`(() => {
      const t = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)});
      t.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await waitForButton('发送')
  }
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1360, height: 840, deviceScaleFactor: 1, mobile: false,
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Fetch.enable', { patterns: [
    { urlPattern: 'https://api.deepseek.com/anthropic/v1/messages' },
    { urlPattern: 'https://api.deepseek.com/v1/tools/*' },
    { urlPattern: '*/api/v1/services/aigc/multimodal-generation/generation' },
  ] })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chat-demo:image-generation', JSON.stringify({
      provider: 'qwen', model: 'qwen-image-3.0', apiKey: 'image-fixture', workspaceId: '', region: 'cn-beijing'
    }))
  ` })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "\nconst fake = {\n  mode: 'off', value: '', sessionId: '', task: '', at: 0, calls: [], done: [], pending: null, shots: [],\n}\nwindow.fake = fake\nwindow.AndroidPhoneTools = {\n  state: () => JSON.stringify({ heartbeat: true, capture: true, captureActive: true, ...fake }),\n  configureHeartbeat(mode, value, task, sessionId) {\n    Object.assign(fake, { mode, value, task, sessionId, at: Date.now() })\n    fake.calls.push({ mode, value, sessionId })\n    return ''\n  },\n  captureFrame() { fake.shots.push(Date.now()); return 'bW9jay1zY3JlZW4=' },\n}\nwindow.AndroidHeartbeat = {\n  pending: () => JSON.stringify(fake.pending),\n  isHeadless: () => false,\n  complete(id, status, text) {\n    fake.done.push({ id, status, text })\n    fake.pending = null\n    window.dispatchEvent(new Event('android-heartbeat'))\n  },\n}\nlocalStorage.setItem('chat-demo:api-key','mock-key')\nlocalStorage.setItem('chat-demo:locale','zh-CN')\n\n  localStorage.setItem('chat-demo:thinking','true')\n  localStorage.setItem('chat-demo:search','true')\n\nlocalStorage.setItem('chat-demo:chat-memory',JSON.stringify({enabled:true,pinned:'请求留档记忆 M-1249'}))\n" })
  await send('Page.navigate', { url: origin })
  try {

    await type('看看游戏画面')
    await click('发送')
    await hasText('收到了游戏画面')
    assert.equal(requests.length, 2)
    const [first, second] = requests
    assert.deepEqual(second.messages.slice(0,first.messages.length), first.messages)
    assert.deepEqual(second.thinking, { type: 'enabled' })
    assert.deepEqual(second.tools, first.tools)
    if (first.safety_check !== undefined) assert.deepEqual(first.safety_check, {level:'high'})
    assert.deepEqual(second.safety_check, first.safety_check)
    assert.deepEqual(second.title, first.title)
    assert.equal(second.messages.at(-2).content[0].signature, 'mock-signature')
    const blocks = second.messages.at(-1).content
    assert.deepEqual(blocks.map(block => block.type), ['tool_result', 'tool_result', 'image'])
    assert.equal(blocks[0].tool_use_id, 'shot-1')
    assert(blocks[0].content.includes('工具截图 1'))
    assert.equal(blocks[1].tool_use_id, 'plan-1')
    assert(JSON.parse(blocks[1].content).ok)
    assert.equal(blocks[2].source.data, 'bW9jay1zY3JlZW4=')
    assert.equal(await evaluate('window.fake.shots.length'), 1)
    assert.equal(await evaluate('window.fake.calls.length'), 1)
    console.log('PASS text-only tool results and sibling image, multi-tool order, thinking signature, KV message prefix, web tools and consistent optional safety field')

    await waitFor(()=>evaluate('document.querySelector("button[aria-label=收藏回复]")?.disabled===false'))
    await click('收藏回复')
    await hasText('收藏 · 1')
    const captured=await evaluate('new Promise(resolve=>{const r=indexedDB.open("chat-demo");r.onsuccess=()=>{const db=r.result;const g=db.transaction("favoriteSnapshots").objectStore("favoriteSnapshots").getAll();g.onsuccess=async()=>{const s=g.result[0];const entries=await Promise.all(s.requestCapture.requests.map(async item=>({...item,payload:undefined,body:item.payload.encoding==="gzip"?await new Response(item.payload.body.stream().pipeThrough(new DecompressionStream("gzip"))).text():await item.payload.body.text()})));resolve({state:s.requestCapture.state,entries});db.close()}}})')
    assert.equal(captured.state,'complete')
    assert.equal(captured.entries.length,2)
    assert.deepEqual(captured.entries.map(entry=>entry.body),rawRequests)
    assert(captured.entries[0].body.includes('请求留档记忆 M-1249'))
    assert(captured.entries[0].body.includes('mem_search'))
    assert(captured.entries[0].body.includes('phone_heartbeat'))
    const secondBody=JSON.parse(captured.entries[1].body)
    assert.equal(secondBody.messages.at(-1).content.at(-1).source.data,'bW9jay1zY3JlZW4=')
    assert.equal(secondBody.messages.at(-2).content[0].signature,'mock-signature')
    assert(secondBody.messages.at(-1).content.some(block=>block.type==='tool_result'))
    assert(!JSON.stringify(captured.entries.map(entry=>entry.headers)).includes('mock-key'))
    await evaluate('window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==="requestPayloads")throw new DOMException("mock quota","QuotaExceededError");return window.originalPut.apply(this,args)}')
    await type('再次看看画面')
    await click('发送')
    await waitFor(()=>requests.length===4)
    await waitFor(()=>evaluate('document.querySelector("button[aria-label=收藏回复]")?.disabled===false'))
    await evaluate('IDBObjectStore.prototype.put=window.originalPut')
    await click('收藏回复')
    await hasText('收藏 · 2')
    const incomplete=await evaluate('new Promise(resolve=>{const r=indexedDB.open("chat-demo");r.onsuccess=()=>{const db=r.result;const g=db.transaction("favoriteSnapshots").objectStore("favoriteSnapshots").getAll();g.onsuccess=()=>{resolve(g.result.find(s=>s.requestCapture.state==="partial")?.requestCapture);db.close()}}})')
    assert.equal(incomplete.state,'partial')
    assert.equal(incomplete.requests.length,2)
    assert(incomplete.requests.every(entry=>!entry.payload))
    console.log('PASS exact final wire JSON, frozen memory, tool schemas and results, screenshot bytes and thinking signatures; capture failure leaves chat usable and marks incomplete')

    imageResponse = { status: 403, body: { code: 'Arrearage', message: 'do-not-copy-provider-message' } }
    await type('请生成一张测试图片')
    await click('发送')
    await waitFor(() => imageRequests.length === 1)
    await waitFor(() => requests.at(-1)?.messages.at(-1)?.content[0]?.tool_use_id === 'image-1')
    const imageFailure = requests.at(-1).messages.at(-1).content[0]
    assert.equal(imageFailure.is_error, true)
    assert.match(imageFailure.content, /余额不足.*HTTP 403.*Arrearage/u)
    assert(!imageFailure.content.includes('do-not-copy-provider-message'))
    await hasText('生图失败')
    await hasText('Arrearage')
    await hasText('生图检查完成')
    assert.equal(imageRequests[0].parameters.response_format, 'b64_json')
    imageResponse = { status: 200, body: { output: { choices: [{ message: { content: [{
      image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7j0AAAAASUVORK5CYII=',
    }] } }] } } }
    await type('请再生成一张测试图片')
    await click('发送')
    await waitFor(() => imageRequests.length === 2)
    await waitFor(() => requests.at(-1)?.messages.at(-1)?.content[0]?.is_error === false)
    await hasText('已生成图片')
    await waitFor(() => evaluate(`[...document.querySelectorAll('[data-chat-message-id]')].some(message => {
      const ordered = [...message.querySelectorAll('img[alt*="测试图"],.ds-assistant-message-main-content')]
      return ordered.length === 3 && ordered[0].innerText.includes('图片前的介绍') &&
        ordered[1].tagName === 'IMG' && ordered[2].innerText.includes('生图检查完成')
    })`))
    console.log('PASS Qwen image failure code in the chat tool and successful PNG attachment')
    assert(!requests.some(r => r.tools.some(t => t.name === 'linux_run')))
    sandboxCase = true
    await evaluate(`window.__singulaSandbox='cap'
      window.AndroidSandbox = {
        state: key => key === 'cap' ? 'on' : 'missing',
        begin: (key,folder,session,n) => key==='cap' && folder && session && n===-1 ? 'job' : '',
        run: (key,id,lang,code,time) => id==='job' && lang==='python' && code==='print(6*7)' && time===20,
        poll: () => JSON.stringify({status:'ok',exit:0,bytes:2,output:'42'}),
        read: () => btoa('42'),
        finish: () => window.jobFinished = true
      }; true`)
    await type('在手机里运行 Python，保存结果')
    await click('发送')
    await hasText('本机测试回复')
    await hasText('计算结果.txt')
    const [before, after] = requests.slice(-2)
    assert(before.tools.some(t => t.name === 'linux_run'))
    assert.deepEqual(before.tools, after.tools)
    assert.deepEqual(before.system, after.system)
    assert.deepEqual(after.messages.slice(0,before.messages.length), before.messages)
    assert.match(after.messages.at(-1).content[0].content, /42.*\nAttached 计算结果.txt/u)
    assert(await evaluate('window.jobFinished'))
    for (const mode of ['duplicate','disconnected']) {
      sandboxCase = mode
      await evaluate(`window.executions=0; window.AndroidSandbox.poll = () => {
        window.executions++; return JSON.stringify({status:${JSON.stringify(mode === 'duplicate' ? 'error' : 'disconnected')},exit:1,bytes:-1,output:'fixture'})
      }; true`)
      await type('测试失败回传-' + mode)
      await click('发送')
      await hasText('本机测试回复' + mode)
      assert.equal(await evaluate('window.executions'), 1)
      const final = requests.at(-1)
      assert(!final.tools.some(t => t.name === 'linux_run'))
      assert.equal(JSON.stringify(final.messages).split('测试失败回传-' + mode).length, 2)
      assert(final.messages.at(-1).content[0].is_error)
      assert.match(final.messages.at(-1).content[0].content, mode === 'duplicate' ? /Repeat blocked/ : /disconnected/)
    }
    await evaluate('window.AndroidSandbox.poll = () => JSON.stringify({status:"ok",exit:0,bytes:2,output:"42"}); true')
    sandboxCase = 'off'
    await evaluate('window.AndroidSandbox.state = () => "off"; true')
    await type('沙箱已关闭')
    await click('发送')
    await hasText('本机测试回复off')
    assert(!requests.at(-1).tools.some(t => t.name === 'linux_run'))
    assert.match(requests.at(-1).messages.at(-1).content[0].content, /disabled/)
    console.log('PASS sandbox attachment, tool prefix, disabled tool rejection and cleanup')
    await waitFor(() => evaluate('!document.querySelector("button[aria-label=停止生成]")'))
    discoveryCase = true
    await type('试试按需制作 Excel 表格')
    await click('发送')
    await hasText('已完成按需加载测试')
    await hasText('检索测试.xlsx')
    const [initial, expanded, delivered] = requests.slice(-3)
    assert(initial.tools.some(t => t.name === 'tool_search'))
    assert(!initial.tools.some(t => t.name === 'create_spreadsheet'))
    assert.deepEqual(expanded.tools.slice(0, initial.tools.length), initial.tools)
    assert(expanded.tools.some(t => t.name === 'create_spreadsheet'))
    assert.deepEqual(expanded.tools, delivered.tools)
    assert.equal(expanded.system, initial.system)
    assert.deepEqual(expanded.messages.slice(0, initial.messages.length), initial.messages)
    const [found, early] = expanded.messages.at(-1).content
    assert.equal(JSON.parse(found.content).tools[0], 'create_spreadsheet')
    assert.equal(early.is_error, true)
    assert.match(delivered.messages.at(-1).content[0].content, /Attached 检索测试.xlsx/)
    console.log('PASS DeepSeek search, batch isolation, append-only definitions and real Excel attachment')
    const program = async (id, code) => {
      codeCase = { id, code }
      await type('组合调用工具 ' + id)
      await click('发送')
      await hasText('完成组合测试' + id)
      const [initial, final] = requests.slice(-2)
      assert(initial.tools.some(t => t.name === 'code_mode'))
      const result = final.messages.at(-1).content[0]
      assert.equal(result.tool_use_id, id)
      return result
    }
    const scope = await program('scope', `
      return [typeof fetch,typeof document,typeof globalThis.AndroidSandbox,typeof process,
        typeof tools.linux_run, typeof tools.code_mode, typeof tools.phone_dial, typeof tools.tool_search]
    `)
    assert.deepEqual(JSON.parse(scope.content), [...Array(7).fill('undefined'),'function'])
    const web = await program('web', `
      const hits = await tools.web_search({query:'example'})
      const pages = await Promise.all(hits.results.map(({url})=>tools.web_fetch({url})))
      return pages.map(p=>p.title)
    `)
    assert.equal(web.content, '["a","b"]')
    console.log('PASS Code Mode web search and parallel page reads')
    await evaluate('window.AndroidSandbox.state = () => "on"; true')
    const combined = await program('combine', `
      const [lookup, catalog] = await Promise.all([
        tools.tool_search({query:'手机沙箱操作接口'}), tools.chat_files_list({scope:'current'})
      ])
      if (!lookup.ready.includes('linux_run') || !catalog.files.length) throw Error('no match')
      const r = await tools.linux_run({lang:'python',code:'print(6*7)'})
      await tools.create_spreadsheet({filename:'组合计算',rows_json:JSON.stringify([['result'],[+r.output+1]])})
      return {total:+r.output+1, type:describeTool('create_spreadsheet').input_schema.type}
    `)
    assert.match(combined.content, /"total":43.*"type":"object"/)
    assert.match(combined.content, /Attached 组合计算.xlsx/)
    await hasText('组合计算.xlsx')
    const invalid = await program('badargs', 'await tools.linux_run({lang:"python", code:"42", space:"other"})')
    assert.equal(invalid.is_error, true)
    assert.match(invalid.content, /Invalid argument space/)
    const infinite = await program('timeout', 'while (true) {}')
    assert.equal(infinite.is_error, true)
    assert.match(infinite.content, /interrupt|time[ds] out/i)
    const recovered = await program('recover', 'return 42')
    assert.equal(recovered.content, '42')
    console.log('PASS QuickJS scope, parallel reads, live sandbox discovery, deferred Excel, validation, interrupt and recovery')
    await click('智能搜索')
    const offline = await program('offline', 'return [typeof tools.web_search, typeof tools.web_fetch]')
    assert.equal(offline.content, '["undefined","undefined"]')
    await testWorkspace({ program, evaluate, requests, waitFor, click, hasText, send })
    const count = requests.length
    await evaluate(`window.AndroidSandbox.begin = (key,folder,session,n) =>
       key==='cap' && folder && session==='' && n===-1 ? 'job' : ''; true`)
    await click('设置')
    await waitForButton('手机工具')
    await click('手机工具')
    await waitForButton('调用诊断')
    await click('调用诊断')
    await hasText('工具结果后新增相同提问 0 条')
    await waitForButton('组合自检')
    await click('组合自检')
    await hasText('组合自检通过')
    assert.equal(requests.length, count)
    console.log('PASS search disabled in Code Mode and local combination test without model requests')
  } catch (error) {
    console.error(await pageText(), JSON.stringify(diagnostics).slice(0, 1600))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
}

async function testWorkspace({ program, evaluate, requests, waitFor, click, hasText, send }) {
  await send('Fetch.enable', { patterns: [
    { urlPattern: 'https://api.deepseek.com/anthropic/v1/messages' },
    { urlPattern: 'https://api.deepseek.com/v1/files*' },
  ] })
  await evaluate('(' + workspaceFixtures.toString() + ')()')
  const read = await program('workspace', `
    const {files} = await tools.chat_files_list({scope:'current'})
    const read = (ext,args) => tools.chat_file_read({file_id:files.find(f=>f.name.endsWith(ext)).file_id,...args})
    const pdf = await read('large.pdf', {mode:'text',page:2})
    const text = await read('test.md',{mode:'text',offset:2,length:5})
    const tail = await read('sample.bin',{mode:'bytes',offset:4,length:3})
    const clip = await read('clip.webm',{mode:'info'})
    await tools.create_document({filename:'本地文档',title:'文档标题',body:'文档正文'})
    return {pdf,text,tail,clip}
  `)
  const initial = JSON.stringify(requests.at(-2))
  assert.match(initial,/Local workspace.*large.pdf/)
  assert(!/WORKSPACE_PAGE|MARKDOWN_PRIVATE|HTML_PRIVATE/.test(initial))
  assert(initial.length < 200000)
  assert.match(read.content, /WORKSPACE_PAGE_TWO/)
  assert.match(read.content, /"text":"MARKD"/)
  assert.match(read.content, /"base64":"BAUG"/)
  assert.match(read.content, /"width":64/)
  const frame = await program('frame', `
    const {files:[clip]} = await tools.chat_files_list({scope:'current',query:'clip.webm'})
    return await tools.chat_file_read({file_id:clip.file_id,timestamp_ms:40})
  `)
  assert.match(JSON.stringify(requests.at(-1).messages.at(-1)), /image\/jpeg/, JSON.stringify(frame).slice(0,300))
  const open = async title => {
    await evaluate(`document.querySelector('[title$="${title}"]').click()`)
    await hasText('保存原件')
  }
  const close = () => evaluate('document.querySelector(\'[role="dialog"] button\').click()')
  await open('large.pdf')
  const pdfPage = () => evaluate('document.querySelector(\'[role="dialog"] img\')?.naturalWidth')
  await waitFor(pdfPage)
  await click('下一页')
  await waitFor(async () => await pdfPage() && await evaluate('document.querySelector(\'[role="dialog"] input\').value === "2"'))
  await close()
  await open('test.md')
  await waitFor(() => evaluate('document.querySelector(\'[role="dialog"] h1\')?.innerText === "MARKDOWN_PRIVATE"'))
  await close()
  await open('本地文档.docx')
  await hasText('文档正文')
  await close()
  await open('view.html')
  await waitFor(() => evaluate(`(() => {
    const frame = document.querySelector('[role=dialog] iframe')
    return frame?.getAttribute('sandbox') === '' && frame.srcdoc.includes('HTML_PRIVATE') &&
      !frame.srcdoc.includes('<script') && !frame.srcdoc.includes('refresh')
  })()`))
  await click('源码')
  await hasText('HTML_PRIVATE')
  await close()
  await evaluate(`window.AndroidHtmlPlayer={
    begin:(token,size)=>{delete window.__singulaHistory;window.htmlTest={token,size,bytes:''};return 'demo'},
    append:(token,id,bytes)=>{window.htmlTest.bytes+=atob(bytes);return id==='demo'},
    launch:(token,id,doc,labels)=>{window.htmlTest.launched=JSON.parse(labels).name;return true}
  };true`)
  await open('view.html')
  await evaluate(`window.__singulaHistory='main-only';[...document.querySelectorAll('[role=dialog] button')].find(b=>b.innerText==='运行').click()`)
  await waitFor(() => evaluate('window.htmlTest?.launched === "view.html"'))
  assert(await evaluate('window.htmlTest.token === "main-only" && window.htmlTest.size === window.htmlTest.bytes.length && window.htmlTest.bytes.includes("<script>throw 42</script>")'))
  await close()
  await evaluate('delete window.AndroidHtmlPlayer')
  console.log('PASS ordered image, local-only 65 MiB PDF, text/bytes, video frame, PDF paging, Markdown, DOCX and sandboxed HTML')
}

async function workspaceFixtures() {
  const pad = 65 * 1024 * 1024
  const header = '%PDF-1.5\n1 0 obj\n<< /Length ' + pad + ' >>\nstream\n'
  let body = '\nendstream\nendobj\n'
  const position = () => header.length + pad + body.length
  const offsets = [header.indexOf('1 0 obj')]
  function object(data) {
    offsets.push(position())
    body += offsets.length + ' 0 obj\n' + data + '\nendobj\n'
  }
  object('<< /Type /Catalog /Pages 3 0 R >>')
  object('<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>')
  for (const id of [7,8]) object('<< /Type /Page /Parent 3 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F 6 0 R >> >> /Contents '+id+' 0 R >>')
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (const name of ['ONE','TWO']) {
    const text = 'BT /F 12 Tf 20 200 Td (WORKSPACE_PAGE_' + name + ') Tj ET'
    object('<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream')
  }
  const xref = position()
  body += 'xref\n0 9\n0000000000 65535 f \n' + offsets.map(p => String(p).padStart(10,'0')+' 00000 n \n').join('') +
    'trailer\n<< /Size 9 /Root 2 0 R >>\nstartxref\n' + xref + '\n%%EOF'
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const context = canvas.getContext('2d')
  const stream = canvas.captureStream(24)
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
  const clip = new Promise(resolve => { recorder.ondataavailable = e => resolve(e.data) })
  recorder.start()
  for (let i = 0; i < 8; i++) {
    context.fillRect(0,0,10+i,10+i)
    await new Promise(resolve => setTimeout(resolve,50))
  }
  recorder.stop()
  const list = new DataTransfer()
  list.items.add(new File([header, new Uint8Array(pad), body], 'large.pdf', {type:'application/pdf'}))
  list.items.add(new File(['# MARKDOWN_PRIVATE'], 'test.md', {type:'text/markdown'}))
  list.items.add(new File([new Uint8Array([0,1,2,3,4,5,6])], 'sample.bin'))
  list.items.add(new File([await clip], 'clip.webm', {type:'video/webm'}))
  stream.getTracks().forEach(track => track.stop())
  list.items.add(new File(['<meta http-equiv="refresh" content="0"><script>throw 42</script><h1>HTML_PRIVATE</h1>'], 'view.html'))
  const input = document.querySelector('input[type=file][accept="*/*"]')
  input.files = list.files
  input.dispatchEvent(new Event('change', {bubbles:true}))
}
