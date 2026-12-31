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
    response.setHeader('Content-Security-Policy',
      "script-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; connect-src 'self' https://api.deepseek.com")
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

  const toolSse = (name, input, id) => [
    { type: 'message_start', message: {} },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null } },
    { type: 'message_stop' },
  ].map((data) => 'event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n').join('')
  const transform = (body) => {
    if (body.tools?.some((tool) => /^mem_/.test(tool.name))) return sse('', 'NO_TOOL')
    requests.push(body)
    const last = body.messages.at(-1).content
    const text = typeof last === 'string' ? last : last.find(part => part.type === 'text')?.text
    if (!body.tools?.some(tool => tool.name === 'phone_heartbeat')) return sse('旧对话', '旧对话答复')
    if (text?.startsWith('<HEARTBEAT>\n')) {
      const event = JSON.parse(text.split('\n')[1])
      if (event.count === 2) return sse('', 'HEARTBEAT_OK')
      return toolSse('phone_capture', { delay_seconds: '1' }, 'shot')
    }
    if (text?.includes('一起玩')) return toolSse('phone_heartbeat', { mode: 'interval', value: '1' }, 'plan')
    if (last[0]?.tool_use_id === 'plan') return sse('陪玩', '开始陪玩')
    if (last[0]?.tool_use_id === 'shot') return toolSse('phone_heartbeat', { mode: 'after', value: '3' }, 'next')
    if (last[0]?.tool_use_id === 'next') return sse('', '画面看到了')
    return sse('旧对话', '普通消息答复')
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
    const initial = request.method === 'OPTIONS'
    let content
    if (!initial) {
      const body = JSON.parse(request.postData)
      content = transform(body)
    }
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: initial ? 204 : 200,
      responseHeaders: Object.entries({
        'content-type': 'text/event-stream',
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'content-type,x-api-key,anthropic-version,anthropic-beta',
        'access-control-allow-methods': 'POST,OPTIONS',
      }).map(([name, value]) => ({ name, value })),
      body: initial ? undefined : Buffer.from(content).toString('base64'),
    })
  })
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  const pageText = () => evaluate('document.body?.innerText || ""')
  const hasText = (text) => waitFor(async () => {
    // Totals are now inside the current-context disclosure.
    if (text.startsWith('会话累计')) {
      await evaluate(`(() => {
        const summary = Array.from(document.querySelectorAll('summary')).find(el => el.textContent.includes('当前上下文'))
        if (summary && !summary.parentElement.open) summary.click()
      })()`)
    }
    return (await pageText()).includes(text)
  })
  const click = (text) => evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x =>
      x.getClientRects().length && !x.disabled &&
      (x.innerText.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}));
    if (!b) throw Error('Button missing: ' + ${JSON.stringify(text)}); b.click()
  })()`)
  const waitForButton = (text) => waitFor(() => evaluate(`[...document.querySelectorAll('button')].some(
    b => b.getClientRects().length && !b.disabled && b.getAttribute('aria-disabled') !== 'true' &&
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
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.deepseek.com/anthropic/v1/messages' }] })
  const installProviderFixture = () => {
    const testCase = localStorage.getItem('test-provider') || 'kimi'
    const provider = ({
      'custom-legacy': 'custom', 'custom-summary': 'custom', 'claude-tool-toggles': 'claude',
      'custom-sandbox-failure': 'custom',
      'openai-summary': 'openai', 'openai-reject': 'openai', 'openai-hidden': 'openai',
      'openai-legacy': 'openai',
      'claude-relay-image': 'custom-anthropic', 'claude-relay-diary': 'custom-anthropic',
    })[testCase] || testCase
    const model = testCase === 'openai-legacy' ? 'gpt-4o' : {
      kimi: 'kimi-k3', glm: 'glm-5', qwen: 'qwen-plus', gemini: 'gemini-3-flash',
      claude: 'claude-opus-5-5', openai: 'gpt-5', custom: 'custom-test', hunyuan: 'hy4-flash',
      grok: 'grok-4.7', 'custom-anthropic': 'claude-opus-5-5',
    }[provider]
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    if (testCase === 'claude-tool-toggles') {
      localStorage.setItem('chat-demo:folder:default:chat-demo:api-key', 'mock-deepseek-key')
    }
    if (testCase === 'claude-relay-image') {
      localStorage.setItem('chat-demo:folder:default:chat-demo:image-generation', JSON.stringify({
        provider: 'qwen', model: 'qwen-image-3.0', apiKey: 'image-fixture', workspaceId: '', region: 'cn-beijing',
      }))
    }
    if (testCase === 'claude-relay-diary') {
      window.diaryResults = []
      window.AndroidHeartbeat = {
        isHeadless: () => false,
        configureDiary: () => true,
        pending: () => JSON.stringify(window.diaryWake ?? null),
        complete(id, state) {
          window.diaryResults.push({ id, state })
          window.diaryWake = null
        },
      }
    }
    localStorage.setItem('chat-demo:folder:default:chat-demo:selected-model', JSON.stringify({ provider, model }))
    localStorage.setItem('chat-demo:folder:default:chat-demo:provider-profiles', JSON.stringify({
      [provider]: {
        apiKey: 'mock-key', models: [model],
        ...(testCase.startsWith('custom-') ? { reasoning: { showSummary: true, effort: 'high' } } : {}),
        ...(testCase === 'openai-hidden' ? { reasoning: { showSummary: false, effort: 'low' } } : {}),
        ...(testCase === 'openai-reject' ? { reasoning: { showSummary: true, effort: 'medium' } } : {}),
        ...(['custom', 'custom-anthropic'].includes(provider) ? { base: 'https://example.test/v1' } : {}),
      },
    }))
    const realFetch = window.fetch.bind(window)
    window.mockBodies = []
    window.rawBodies = []
    window.imageCacheReads = []
    const imageCache = new Set()
    // Emulate a relay that indexes explicitly marked prefixes without backwards lookups.
    const readImageCache = (request) => {
      const keys = request.messages.flatMap((message, index) =>
        (Array.isArray(message.content) ? message.content : []).flatMap((block, blockIndex) =>
          block.cache_control ? [JSON.stringify({
            model: request.model, tools: request.tools, system: request.system,
            messages: [...request.messages.slice(0, index), { ...message, content: message.content.slice(0, blockIndex + 1) }],
          }, (name, value) => name === 'cache_control' ? undefined : value)] : []))
      const read = keys.some(key => imageCache.has(key)) ? 350 : 0
      keys.forEach(key => imageCache.add(key))
      window.imageCacheReads.push(read)
      return read
    }
    window.fetch = async (url, options) => {
      if (options?.method !== 'POST') return realFetch(url, options)
      const body = JSON.parse(options.body)
      if (String(url).endsWith('/multimodal-generation/generation')) {
        return Response.json({ output: { choices: [{ message: { content: [{
          image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7j0AAAAASUVORK5CYII=',
        }] } }] } })
      }
      window.rawBodies.push(options.body)
      window.mockBodies.push({ url, ...body })
      if (window.discoverTool) {
        window.discoverTool = false
        const name = 'tool_search', id = 'lookup', input = { query: '查日记' }
        const args = JSON.stringify(input)
        const frames = provider === 'claude' || provider === 'custom-anthropic' ? [
          { type: 'message_start', message: {} },
          { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
          { type: 'message_stop' },
        ] : provider === 'openai' ? [
          { type: 'response.completed', response: { output: [{ type: 'function_call', name, arguments: args, call_id: id }] } },
        ] : [
          { choices: [{ delta: { tool_calls: [{ id, index: 0, type: 'function', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }] },
        ]
        return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      if (testCase === 'openai-reject' && body.reasoning?.summary) {
        return Response.json({error:{message:"Unsupported parameter: 'reasoning.summary'"}},{status:400})
      }
      if (testCase === 'openai-summary' && window.mockBodies.length === 1) {
        const item = {type:'reasoning',id:'rs_1',encrypted_content:'opaque-data',
          summary:[{type:'summary_text',text:'首轮摘要'}]}
        const frames = [
          {type:'response.reasoning_summary_text.delta',output_index:0,summary_index:0,delta:'首轮'},
          {type:'response.reasoning_summary_text.done',output_index:0,summary_index:0,text:'首轮摘要'},
          {type:'response.output_item.done',output_index:0,item},
          {type:'response.completed',response:{output:[item,
            {type:'function_call',name:'chat_files_list',arguments:'{}',call_id:'call_1'}]}},
        ]
        return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{
          headers:{'content-type':'text/event-stream'},
        })
      }
      if (testCase === 'claude-relay-diary' && window.mockBodies.length === 1) {
        return Response.json({ error: { message: 'Service temporarily unavailable' } }, { status: 503 })
      }
      const responseBlocks = body.messages?.at(-1)?.content
      if (window.rejectToolResultBreakpoint && Array.isArray(responseBlocks) &&
        responseBlocks.some(block => block.type === 'tool_result' && block.cache_control)) {
        return Response.json({ error: { message: 'Unknown field cache_control on tool_result' } }, { status: 400 })
      }
      const cacheRead = testCase === 'claude-relay-image' ? readImageCache(body) : 350
      if (window.requestImage) {
        window.requestImage = false
        const frames = [
          { type: 'message_start', message: { usage: {
            input_tokens: 450, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 200,
          } } },
          { type: 'content_block_start', index: 0, content_block: {
            type: 'tool_use', name: 'generate_image', id: 'relay-image', input: { filename: '缓存测试图', prompt: 'a blue square' },
          } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
          { type: 'message_stop' },
        ]
        return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      if (testCase === 'custom-legacy') {
        const field = ['stream_options', 'include_reasoning', 'reasoning_effort'].find(key => key in body)
        if (field) return Response.json({ error: { message: 'Unknown field ' + field } }, { status: 400 })
      }
      if (testCase === 'custom-sandbox-failure' && window.mockBodies.length === 1) {
        const fn = { name:'linux_run', arguments:JSON.stringify({lang:'python',code:'print(1)'}) }
        const tool_calls = [{ id:'failed-linux',index:0,type:'function',function:fn }]
        const event = {choices:[{delta:{tool_calls}, finish_reason:'tool_calls'}]}
        return new Response('data: ' + JSON.stringify(event) + '\n\n', {headers:{'content-type':'text/event-stream'}})
      }
      if (testCase === 'custom-summary' && window.mockBodies.length === 1) {
        const frames = [
          { delta: { reasoning_content: '工具前摘要' } },
          { delta: { tool_calls: [{
            id: 'summary-tool', index: 0, type: 'function', function: { name: 'chat_files_list', arguments: '{}' },
          }] }, finish_reason: 'tool_calls' },
        ]
        return new Response(frames.map(choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n').join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      if (window.rejectClaudeToolBeta && new Headers(options.headers).has('anthropic-beta')) {
        window.rejectClaudeToolBeta = false
        return Response.json({ error: { message: 'This account does not support inline-tools-2026-09-15' } }, { status: 400 })
      }
      if (window.requestDisabledHeartbeat) {
        window.requestDisabledHeartbeat = false
        const frames = [
          { type: 'message_start', message: {} },
          { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'phone_heartbeat', id: 'disabled-tool', input: {} } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
          { type: 'message_stop' },
        ]
        return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      const answer = '用量测试 ' + testCase
      const request = { prompt_tokens: 1000, completion_tokens: 30 }
      const usage = provider === 'kimi' ? {
        ...request, cached_tokens: 350, prompt_tokens_details: { cache_write_tokens: 200 },
      } : provider === 'hunyuan' ? {
        ...request, cache_read_tokens: 350, cache_write_tokens: 200,
      } : provider === 'qwen' ? {
        ...request, prompt_tokens_details: { cached_tokens: 350, cache_creation_input_tokens: 200 },
      } : { ...request, prompt_tokens_details: { cached_tokens: 350 } }
      const frames = provider === 'claude' || provider === 'custom-anthropic' ? [
        { type: 'message_start', message: { usage: { input_tokens: 450, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 200, output_tokens: 1 } } },
        ...(body.thinking ? [
          { type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'',signature:''} },
          { type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'Claude 思考摘要'} },
          { type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'mock-signature'} },
          { type:'content_block_stop',index:0 },
        ] : []),
        { type: 'content_block_start', index: body.thinking ? 1 : 0, content_block: { type: 'text', text: answer } },
        { type: 'content_block_stop', index: body.thinking ? 1 : 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } },
        { type: 'message_stop' },
      ] : provider === 'openai' || provider === 'grok' ? [
        ...(provider === 'grok' ? [{type:'response.reasoning_text.delta',delta:'Grok 摘要'}] : []),
        { type: 'response.output_text.delta', delta: answer },
        { type: 'response.completed', response: {
          ...(['openai-summary','openai-hidden'].includes(testCase) ? {output:[
            {type:'reasoning',encrypted_content:'opaque-data',summary:[{type:'summary_text',text:'末帧摘要'}]},
            {type:'message',role:'assistant',content:[{type:'output_text',text:answer}]},
          ]} : {}),
          usage: { input_tokens: 1000, output_tokens: 30, input_tokens_details: { cached_tokens: 350 } } } },
      ] : [
        ...(['kimi','glm','qwen','gemini','hunyuan'].includes(provider) ? [
          { choices: [{delta:{[provider === 'gemini' ? 'reasoning' : 'reasoning_content']:provider+' 流式摘要'}}] },
        ] : []),
        { choices: [{ delta: { content: answer }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ...(testCase === 'custom-legacy' ? [] : [{ choices: [], usage }]),
        '[DONE]',
      ]
      return new Response(frames.map(frame => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
  }
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installProviderFixture.toString()})()` })
  await send('Page.navigate', { url: origin })
  try {
    await waitForButton('从相册选图')
    const pickers = await evaluate(`(() => {
      const inputs = []
      const intercept = event => {
        if (event.target.matches('input[type=file]')) {
          event.preventDefault()
          inputs.push(event.target)
        }
      }
      document.addEventListener('click', intercept, true)
      for (const label of ['从相册选图', '上传文件']) {
        document.querySelector('button[aria-label="' + label + '"]').click()
      }
      document.removeEventListener('click', intercept, true)
      const [photos, files] = inputs
      const transfer = new DataTransfer()
      const bytes = atob(document.createElement('canvas').toDataURL().split(',')[1])
      const png = Uint8Array.from(bytes, c => c.charCodeAt(0))
      for (const name of ['album-a.png', 'album-b.png']) {
        transfer.items.add(new File([png], name, { type: 'image/png' }))
      }
      photos.files = transfer.files
      photos.dispatchEvent(new Event('change', { bubbles: true }))
      photos.dispatchEvent(new Event('cancel', { bubbles: true }))
      return [photos.accept, photos.multiple, photos.files.length, files.accept === '*/*', files.multiple]
    })()`)
    assert.deepEqual(pickers, ['image/*', true, 0, true, true])
    await waitFor(() => evaluate(`['album-a.png','album-b.png'].every(name =>
      document.querySelector('img[alt="' + name + '"]')?.naturalWidth > 0)`))
    assert.equal(await evaluate('window.mockBodies.length'), 0)
    console.log('PASS separate album and document pickers, image multi-select, reset and cancel')

    for (const provider of ['kimi', 'glm', 'qwen', 'gemini', 'claude', 'custom-anthropic', 'openai', 'custom', 'hunyuan', 'grok']) {
      await evaluate('localStorage.setItem("test-provider",' + JSON.stringify(provider) + ')')
      await send('Page.reload')
      await type('确认模型用量')
      await click('发送')
      await hasText('用量测试 ' + provider)
      await hasText('会话累计 1,030 Token')
      await hasText('当前上下文 1,030 Token')
      await hasText('输入 1,000（缓存命中 350） · 输出 30')
      const [body] = await evaluate('window.mockBodies')
      assert.equal(body.include_reasoning, undefined, provider)
      assert.equal(body.reasoning_effort, undefined, provider)
      if (provider === 'openai') {
        assert.deepEqual(body.reasoning,{summary:'auto'})
        assert.equal(body.url,'https://api.openai.com/v1/responses')
      }
      if (provider === 'gemini') {
        assert.deepEqual(body.extra_body,{google:{thinking_config:{include_thoughts:true}}})
      }
      if (['kimi','glm','qwen','gemini','hunyuan'].includes(provider)) await hasText(provider+' 流式摘要')
      if (provider === 'grok') await hasText('Grok 摘要')
      if (['kimi', 'glm', 'qwen', 'gemini', 'hunyuan', 'custom'].includes(provider)) {
        assert.equal(body.stream_options.include_usage, true, provider)
      } else {
        assert.equal(body.stream_options, undefined, provider)
      }
      if (provider === 'claude') {
        assert.equal(body.url, 'https://api.anthropic.com/v1/messages')
        assert.deepEqual(body.cache_control, { type: 'ephemeral' })
      }
      if (provider === 'custom-anthropic') {
        assert.equal(body.url, 'https://example.test/v1/messages')
        assert.equal(body.cache_control, undefined)
        assert.deepEqual(body.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' })
      }
      if (provider === 'hunyuan') {
        assert.equal(body.url, 'https://tokenhub.tencentmaas.com/v1/chat/completions')
        assert(Array.isArray(body.messages) && body.input === undefined)
      }
      if (provider === 'grok') {
        assert.equal(body.url, 'https://api.x.ai/v1/responses')
        assert(Array.isArray(body.input) && body.messages === undefined)
        assert.equal(body.instructions, undefined)
        assert.equal(body.store, false)
      }

      await waitFor(()=>evaluate('document.querySelector("button[aria-label=收藏回复]")?.disabled===false'))
      await click('收藏回复')
      await waitFor(()=>evaluate('document.querySelector("button[aria-label=取消收藏]")?.getAttribute("aria-pressed")==="true"'))
      const capture = await waitFor(() => evaluate(`new Promise((resolve, reject) => {
        const request = indexedDB.open('chat-demo')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const getAll = db.transaction('favoriteSnapshots').objectStore('favoriteSnapshots').getAll()
          getAll.onerror = () => { db.close(); reject(getAll.error) }
          getAll.onsuccess = async () => {
            try {
              const snapshot = getAll.result.find(item => item.session.messages.at(-1).provider === ${JSON.stringify(provider)})
              if (!snapshot) return resolve(null)
              const entries = await Promise.all(snapshot.requestCapture.requests.map(async ({ url, headers, payload }) => ({
                url, headers,
                body: payload.encoding === 'gzip'
                  ? await new Response(payload.body.stream().pipeThrough(new DecompressionStream('gzip'))).text()
                  : await payload.body.text(),
              })))
              resolve({ state: snapshot.requestCapture.state, entries, usage: snapshot.session.messages.at(-1).usage })
            } catch (error) {
              reject(error)
            } finally {
              db.close()
            }
          }
        }
      })`))
      assert.equal(capture.state,'complete',provider)
      assert.deepEqual(capture.entries.map(entry=>entry.body),await evaluate('window.rawBodies'),provider)
      assert.equal(capture.entries[0].url,body.url,provider)
      assert(!JSON.stringify(capture.entries[0].headers).includes('mock-key'),provider)

      if (['kimi', 'claude', 'custom-anthropic', 'qwen', 'hunyuan'].includes(provider)) {
        assert.equal(capture.usage.cache_creation_input_tokens, 200)
        assert.equal(capture.usage.input_tokens, 450)
      }
      if (provider === 'grok' || provider === 'hunyuan') {
        assert.equal(typeof body.prompt_cache_key, 'string')
        await type('继续检查缓存')
        await click('发送')
        await hasText('会话累计 2,060 Token')
        const [, followUp] = await evaluate('window.mockBodies')
        assert.equal(followUp.prompt_cache_key, body.prompt_cache_key, provider)
      }
      console.log('PASS ' + provider)
    }

    const { testReasoning } = await import('./provider-reasoning.mjs')
    await testReasoning({ evaluate, send, type, click, hasText, pageText, waitForButton })
    await evaluate('localStorage.setItem("test-provider", "custom-legacy")')
    await send('Page.reload')
    await type('确认旧中转兼容')
    await click('发送')
    await hasText('用量测试 custom-legacy')
    await hasText('会话累计 — Token')
    const [first, retry, withoutSummary, compatible] = await evaluate('window.mockBodies')
    assert.equal(first.stream_options.include_usage, true)
    assert.equal(retry.stream_options, undefined)
    assert.equal(retry.include_reasoning, true)
    assert.equal(withoutSummary.include_reasoning, undefined)
    assert.equal(withoutSummary.reasoning_effort, 'high')
    assert.equal(compatible.reasoning_effort, undefined)
    assert.deepEqual(compatible.messages, first.messages)
    assert.deepEqual(compatible.tools, first.tools)
    console.log('PASS custom legacy gateway without stream_options or reasoning fields')

    await evaluate('localStorage.setItem("test-provider", "custom-summary")')
    await send('Page.reload')
    await type('推理摘要与工具回放')
    await click('发送')
    await hasText('用量测试 custom-summary')
    await hasText('工具前摘要')
    const [beforeTool, afterTool] = await evaluate('window.mockBodies')
    for (const turn of [beforeTool, afterTool]) {
      assert.equal(turn.include_reasoning, true)
      assert.equal(turn.reasoning_effort, 'high')
    }
    assert.deepEqual(afterTool.tools, beforeTool.tools)
    assert.deepEqual(afterTool.messages.slice(0, beforeTool.messages.length), beforeTool.messages)
    assert.equal(afterTool.messages.at(-2).reasoning_content, '工具前摘要')
    assert.equal(afterTool.messages.at(-1).tool_call_id, 'summary-tool')
    console.log('PASS custom reasoning settings persist through tool execution and preserve the prefix')

    await evaluate('localStorage.setItem("test-provider", "custom-sandbox-failure")')
    await send('Page.reload')
    await type('请检查一次沙箱断开')
    await evaluate(`window.__singulaSandbox='fixture'
      window.AndroidSandbox = {
        state:()=>'on', networkState:()=>'on', begin:()=> 'one', run:()=>true,
        poll:()=>JSON.stringify({status:'disconnected'}), finish:()=>{}
      };true`)
    await click('发送')
    await hasText('用量测试 custom-sandbox-failure')
    const [initial, failed] = await evaluate('window.mockBodies')
    assert(initial.tools.some(tool=>tool.function.name==='linux_run' && tool.function.description.includes('WebSocket')))
    assert(!failed.tools.some(tool=>tool.function.name==='linux_run'))
    assert(failed.tools.some(tool=>tool.function.name==='chat_files_list'))
    assert.deepEqual(failed.messages.slice(0,initial.messages.length),initial.messages)
    assert.deepEqual(failed.messages.slice(initial.messages.length).map(m=>m.role),['assistant','tool'])
    assert.equal(failed.messages.at(-1).tool_call_id,'failed-linux')
    assert.match(failed.messages.at(-1).content,/Tool error.*disconnected/)
    console.log('PASS custom sandbox failure adds one tool error with no new user message and keeps unrelated tools')

    const scoped = 'chat-demo:folder:default:chat-demo:'
    await evaluate(`localStorage.setItem('test-provider', 'claude-tool-toggles');
      localStorage.setItem('${scoped}search', 'false');
      localStorage.setItem('${scoped}phone-tools', '{}')`)
    await send('Page.reload')
    await type('工具开关缓存测试')
    await click('发送')
    await hasText('会话累计 1,030 Token')

    await click('智能搜索')
    await evaluate(`localStorage.setItem('${scoped}phone-tools', '{"heartbeat":true}')`)
    await type('开启搜索和心跳后继续')
    await click('发送')
    await hasText('会话累计 2,060 Token')

    await click('智能搜索')
    await evaluate(`localStorage.setItem('${scoped}phone-tools', '{}'); window.requestDisabledHeartbeat = true`)
    await type('关闭搜索和心跳后继续')
    await click('发送')
    await hasText('会话累计 3,090 Token')

    const [before, enabled, disabled, denied] = await evaluate('window.mockBodies')
    for (const request of [enabled, disabled, denied]) {
      assert.deepEqual(request.tools, before.tools)
      assert.deepEqual(request.cache_control, before.cache_control)
    }
    assert.deepEqual(enabled.messages.slice(0, before.messages.length), before.messages)
    const comparable = (messages) => JSON.stringify(messages, (key, value) => key === 'cache_control' ? undefined : value)
    assert.equal(comparable(disabled.messages.slice(0, enabled.messages.length)), comparable(enabled.messages))
    assert.deepEqual(denied.messages.slice(0, disabled.messages.length), disabled.messages)
    const added = enabled.messages.at(-1).content.filter(({ type }) => type === 'tool_addition').map(({ tool }) => tool.definition.name)
    const removed = disabled.messages.at(-1).content.filter(({ type }) => type === 'tool_removal').map(({ tool }) => tool.name)
    assert.deepEqual(added.sort(), ['phone_heartbeat', 'web_fetch', 'web_search'])
    assert.deepEqual(removed.sort(), added)
    assert.equal(denied.messages.at(-1).content[0].is_error, true)
    assert.match(denied.messages.at(-1).content[0].content, /disabled or unavailable/)

    await waitFor(() => evaluate(`new Promise((resolve, reject) => {
      const open = indexedDB.open('chat-demo')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const sessions = db.transaction('sessions').objectStore('sessions').getAll()
        sessions.onerror = () => { db.close(); reject(sessions.error) }
        sessions.onsuccess = () => {
          const session = sessions.result.find(({ messages }) => messages.some(
            message => message.role === 'user' && message.content === '关闭搜索和心跳后继续'
          ))
          resolve(session?.messages.at(-1)?.status === 'done')
          db.close()
        }
      }
    })`))
    await send('Page.reload')
    await hasText('工具开关缓存测试')
    await evaluate(`Array.from(document.querySelectorAll('div')).find(node =>
      node.children.length === 0 && node.innerText === '工具开关缓存测试').click()`)
    await hasText('关闭搜索和心跳后继续')
    await evaluate('window.rejectClaudeToolBeta = true')
    await type('兼容回退后继续')
    await click('发送')
    await hasText('会话累计 4,120 Token')
    const [betaRequest, plainRequest] = await evaluate('window.mockBodies')
    assert.equal(comparable(betaRequest.messages.slice(0, disabled.messages.length)), comparable(disabled.messages))
    assert(!plainRequest.messages.some(({ role }) => role === 'system'))
    assert.deepEqual(plainRequest.cache_control, { type: 'ephemeral' })
    console.log('PASS Claude tool enable, disable, unchanged cache prefix, denied execution, and beta fallback')

    await evaluate("localStorage.setItem('test-provider', 'claude-relay-image')")
    await send('Page.reload')
    await waitForButton('开启新对话')
    await click('开启新对话')
    await evaluate('window.requestImage = true')
    await type('请生成一张缓存测试图')
    await click('发送')
    await hasText('已生成图片')
    await hasText('用量测试 claude-relay-image')
    await type('出图以后继续对话')
    await click('发送')
    await waitFor(() => evaluate('window.mockBodies.length === 3'))
    const [imageTurn, imageToolResult, afterImage] = await evaluate('window.mockBodies')
    assert.equal(afterImage.system, imageTurn.system)
    assert.equal(imageToolResult.system, imageTurn.system)
    assert.deepEqual(afterImage.tools, imageTurn.tools)
    assert.deepEqual(imageToolResult.messages.slice(0, imageTurn.messages.length), imageTurn.messages)
    assert.deepEqual(afterImage.messages.slice(0, imageTurn.messages.length), imageTurn.messages)
    assert.match(comparable(imageTurn.messages.at(-1)), /Image references available for this user turn, newest first: \[\]/)
    assert.match(comparable(afterImage.messages.at(-1)), /earlier generated image/)
    assert.deepEqual(imageToolResult.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' })
    assert.deepEqual(afterImage.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' })
    assert.deepEqual(await evaluate('window.imageCacheReads'), [0, 350, 350])
    console.log('PASS Claude relay preserves the original cache breakpoint on image-tool replay and the next user turn')

    await hasText('会话累计 2,710 Token')
    await click('开启新对话')
    await evaluate('window.requestImage = true; window.rejectToolResultBreakpoint = true')
    await type('测试兼容中转生成图片')
    await click('发送')
    await waitFor(() => evaluate('window.mockBodies.length === 6'))
    const [, , , legacyImage, rejectedToolResult, retriedToolResult] = await evaluate('window.mockBodies')
    assert.deepEqual(rejectedToolResult.messages.slice(0, legacyImage.messages.length), legacyImage.messages)
    assert.deepEqual(retriedToolResult.messages.slice(0, legacyImage.messages.length), legacyImage.messages)
    assert.equal(retriedToolResult.messages.at(-1).content.at(-1).cache_control, undefined)
    assert.deepEqual(await evaluate('window.imageCacheReads'), [0, 350, 350, 0, 350])
    console.log('PASS relay rejecting cache_control on the tool result falls back to the original cache breakpoint')

    await evaluate("localStorage.setItem('test-provider', 'claude-relay-diary')")
    await send('Page.reload')
    await hasText('默认文件夹')
    await evaluate(`new Promise((resolve, reject) => {
      const start = new Date(2026, 10, 18, 12).getTime();
      const dueAt = new Date(2026, 10, 19, 0, 15).getTime();
      localStorage.setItem('${scoped}diary-enabled-at', String(start - 1));
      const request = indexedDB.open('chat-demo');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite');
        const session = { id: 'diary-retry', folderId: 'default', title: '日记重试测试', createdAt: start, updatedAt: start + 1 };
        tx.objectStore('sessionSummaries').put({ ...session, fileIds: [] });
        tx.objectStore('sessions').put({ ...session, messages: [
          { id: 'diary-user', role: 'user', createdAt: start, content: '昨天看见了月亮' },
          { id: 'diary-reply', role: 'assistant', createdAt: start + 1, model: 'claude-opus-5-5',
            provider: 'custom-anthropic', status: 'done', blocks: [{ type: 'text', text: '我记得这件事' }] },
        ] });
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => {
          db.close();
          window.wakeDiary = id => {
            window.diaryWake = { id, kind: 'diary', dueAt };
            window.dispatchEvent(new Event('android-heartbeat'));
          };
          window.wakeDiary('first');
          resolve(true);
        };
      };
    })`)
    await waitFor(() => evaluate('window.diaryResults.length === 1'))
    assert.equal(await evaluate('window.mockBodies.length'), 2)
    const [firstDiaryRequest, secondDiaryRequest] = await evaluate('window.mockBodies')
    assert.deepEqual(firstDiaryRequest, secondDiaryRequest)
    assert.deepEqual(secondDiaryRequest.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' })
    assert.equal(secondDiaryRequest.tools, undefined)
    await evaluate("window.wakeDiary('duplicate')")
    await waitFor(() => evaluate('window.diaryResults.length === 2'))
    assert.equal(await evaluate('window.mockBodies.length'), 2)
    assert.deepEqual(await evaluate('window.diaryResults'), [{ id: 'first', state: 'done' }, { id: 'duplicate', state: 'done' }])
    const diaries = await evaluate(`new Promise((resolve, reject) => {
      const open = indexedDB.open('chat-demo');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction('diaries').objectStore('diaries').getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => { db.close(); resolve(request.result); };
      };
    })`)
    assert.equal(diaries.length, 1)
    assert.equal(diaries[0].anchorMessageId, 'diary-reply')
    assert.equal(diaries[0].day, '2026-11-18')
    assert.equal(diaries[0].text, '用量测试 claude-relay-diary')
    console.log('PASS nightly diary retries once after a temporary provider failure and saves one copy')
    for (const provider of ['openai', 'custom', 'custom-anthropic', 'claude']) {
      await evaluate('localStorage.setItem("test-provider",' + JSON.stringify(provider) + ')')
      await send('Page.reload')
      await waitForButton('开启新对话')
      await click('开启新对话')
      await evaluate('window.discoverTool = true')
      await type('检索可用的日记工具')
      await click('发送')
      await waitFor(() => evaluate('window.mockBodies.length === 2'))
      await hasText('用量测试 ' + provider)
      const [first, next] = await evaluate('window.mockBodies')
      const names = body => body.tools.map(t => t.name ?? t.function.name)
      assert(names(first).includes('tool_search'))
      if (provider === 'claude') {
        assert(first.messages.at(-1).content.some(b => b.tool?.definition?.name === 'code_mode'))
      } else {
        assert(names(first).includes('code_mode'))
      }
      assert(!names(first).includes('diary_search'))
      if (provider === 'claude') {
        assert.deepEqual(next.tools, first.tools)
        assert.deepEqual(first.messages, next.messages.slice(0, first.messages.length))
        assert(next.messages.at(-1).content.some(b => b.tool?.definition?.name === 'diary_search'))
      } else {
        assert.deepEqual(next.tools.slice(0, first.tools.length), first.tools)
        assert(names(next).includes('diary_search'))
      }
      await type('这条不再检索')
      await click('发送')
      await waitFor(() => evaluate('window.mockBodies.length === 3'))
      const last = await evaluate('window.mockBodies[2]')
      assert.deepEqual(last.tools, first.tools)
      if (provider === 'claude') assert(!JSON.stringify(last.messages).includes('"name":"diary_search"'))
      console.log('PASS lazy discovery and reset', provider)
    }
    await evaluate(`localStorage.setItem('${scoped}tool-search','false');localStorage.setItem('${scoped}code-mode','false');localStorage.setItem('test-provider','openai')`)
    await send('Page.reload')
    await type('使用完整工具列表')
    await click('发送')
    await waitFor(() => evaluate('window.mockBodies.length === 1'))
    const full = await evaluate('window.mockBodies[0].tools.map(t => t.name)')
    assert(full.includes('diary_search') && !full.includes('tool_search'))
    assert(!full.includes('code_mode'))
    await evaluate(`localStorage.removeItem('${scoped}tool-search');localStorage.removeItem('${scoped}code-mode')`)
    console.log('PASS full catalog setting')
    await evaluate("localStorage.setItem('test-provider', 'custom')")
    await send('Page.reload')
    await waitFor(() => evaluate('!!window.mockBodies && !window.diaryResults && !!document.querySelector("textarea")'))
    const { testReplyStreams } = await import('./reply-streams.mjs')
    await testReplyStreams({ evaluate, click, type, hasText, waitForButton })
  } catch (error) {
    console.error(await pageText(), JSON.stringify(diagnostics).slice(0, 1600))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
}
