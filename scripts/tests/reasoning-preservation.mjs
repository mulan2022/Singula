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
const profile = mkdtempSync(join(tmpdir(), 'deepseek-reasoning-'))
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 840, deviceScaleFactor: 1, mobile: false })
  await send('Runtime.enable')
  await send('Log.enable')

  const installFixture = () => {
    const scenario = localStorage.getItem('test-scenario') || 'kimi'
    const providerMap = {
      kimi: { provider: 'kimi', model: 'kimi-k3' },
      glm: { provider: 'glm', model: 'glm-5' },
      qwen: { provider: 'qwen', model: 'qwen-plus' },
      hunyuan: { provider: 'hunyuan', model: 'hy4' },
      gemini: { provider: 'gemini', model: 'gemini-3-flash' },
      custom: { provider: 'custom', model: 'custom-reasoner' },
      'custom-strict': { provider: 'custom', model: 'strict-model' },
      grok: { provider: 'grok', model: 'grok-4.7' },
      claude: { provider: 'claude', model: 'claude-opus-5-5' },
      'claude-46': { provider: 'claude', model: 'claude-opus-4-6' },
      'claude-legacy': { provider: 'claude', model: 'claude-sonnet-4-5' },
      'claude-relay-fallback': { provider: 'custom-anthropic', model: 'claude-opus-4-6' },
    }
    const { provider, model } = providerMap[scenario]
    const scoped = 'chat-demo:folder:default:chat-demo:'
    localStorage.setItem('chat-demo:locale', 'zh-CN')
    localStorage.setItem(scoped + 'selected-model', JSON.stringify({ provider, model }))
    localStorage.setItem(scoped + 'provider-profiles', JSON.stringify({
      kimi: { apiKey: 'mock-key', models: ['kimi-k3'] },
      glm: { apiKey: 'mock-key', models: ['glm-5'] },
      qwen: { apiKey: 'mock-key', models: ['qwen-plus'] },
      hunyuan: { apiKey: 'mock-key', models: ['hy4'] },
      gemini: { apiKey: 'mock-key', models: ['gemini-3-flash'] },
      custom: { apiKey: 'mock-key', models: [model], base: 'https://example.test/v1' },
      grok: { apiKey: 'mock-key', models: ['grok-4.7'] },
      claude: { apiKey: 'mock-key', models: ['claude-opus-5-5', 'claude-opus-4-6', 'claude-sonnet-4-5'] },
      'custom-anthropic': { apiKey: 'mock-key', models: ['claude-opus-4-6'], base: 'https://example.test/v1' },
    }))
    const realFetch = window.fetch.bind(window)
    window.mockBodies = []
    let callCount = 0
    window.fetch = async (url, options) => {
      if (options?.method !== 'POST') return realFetch(url, options)
      const body = JSON.parse(options.body)
      window.mockBodies.push({ url, ...body })
      callCount += 1
      const sse = (frames) => new Response(
        frames.map((frame) => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } }
      )
      if (scenario === 'custom-strict' && Array.isArray(body.messages) && body.messages.some((m) => 'reasoning_content' in m)) {
        return Response.json({ error: { message: 'Unknown field reasoning_content' } }, { status: 400 })
      }
      if (scenario === 'claude-relay-fallback') {
        if (body.thinking?.display) {
          return Response.json({ error: { message: 'Extra inputs are not permitted: display' } }, { status: 400 })
        }
        if (body.thinking?.type === 'adaptive') {
          return Response.json({ error: { message: 'thinking.type: adaptive is not supported' } }, { status: 400 })
        }
        if (window.rejectAllThinking && body.thinking) {
          return Response.json({ error: { message: 'This model does not support extended thinking' } }, { status: 400 })
        }
        return sse([
          { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } },
          ...(body.thinking ? [
            { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '中转回退思考', signature: 'sig-fb' } },
            { type: 'content_block_stop', index: 0 },
          ] : []),
          { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '中转回退回复 ' + callCount } },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } },
          { type: 'message_stop' },
        ])
      }
      if (scenario === 'claude-46' || scenario === 'claude-legacy') {
        return sse([
          { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } },
          ...(body.thinking ? [
            { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'Opus 思考摘要 ' + callCount, signature: 'sig-' + callCount } },
            { type: 'content_block_stop', index: 0 },
          ] : []),
          { type: 'content_block_start', index: 1, content_block: { type: 'text', text: scenario + ' 回复 ' + callCount } },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 15 } },
          { type: 'message_stop' },
        ])
      }
      if (scenario === 'claude') {
        if (callCount === 1) {
          return sse([
            { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'enc-redacted-1' } },
            { type: 'content_block_stop', index: 0 },
            { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tool-1', name: 'diary_search', input: { query: 'test' } } },
            { type: 'content_block_stop', index: 1 },
            { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } },
            { type: 'message_stop' },
          ])
        }
        return sse([
          { type: 'message_start', message: { usage: { input_tokens: 120, output_tokens: 1 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'Claude 内部思考', signature: 'sig-1' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'content_block_start', index: 1, content_block: { type: 'text', text: 'Claude 回复 ' + callCount } },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } },
          { type: 'message_stop' },
        ])
      }
      if (scenario === 'grok') {
        return sse([
          { type: 'response.reasoning_text.delta', delta: 'Grok 原始思考 ' + callCount },
          { type: 'response.output_text.delta', delta: 'Grok 回复 ' + callCount },
          { type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 20 } } },
        ])
      }
      if (scenario === 'kimi') {
        if (callCount === 1) {
          return sse([
            { choices: [{ delta: { reasoning_content: '第一轮完整思考' }, finish_reason: null }] },
            { choices: [{ delta: { content: 'Kimi 第一轮正文' }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
            '[DONE]',
          ])
        }
        if (callCount === 2) {
          // Whitespace-only reasoning_content like the PDF collapse screenshot
          return sse([
            { choices: [{ delta: { reasoning_content: '\n' }, finish_reason: null }] },
            { choices: [{ delta: { content: '......\n\nKimi 第二轮正文' }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
            '[DONE]',
          ])
        }
        if (callCount === 3) {
          // Tool call with empty reasoning_content: must still echo reasoning_content on tool follow-up
          return sse([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'diary_search', arguments: '{"query":"hello"}' } }] }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
            '[DONE]',
          ])
        }
        return sse([
          { choices: [{ delta: { reasoning_content: '工具后恢复思考' }, finish_reason: null }] },
          { choices: [{ delta: { content: 'Kimi 工具后正文' }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
          '[DONE]',
        ])
      }
      if (scenario === 'custom') {
        return sse([
          { choices: [{ delta: { reasoning: 'OpenRouter 思考 ' + callCount }, finish_reason: null }] },
          { choices: [{ delta: { content: 'Custom 回复 ' + callCount }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
          '[DONE]',
        ])
      }
      return sse([
        { choices: [{ delta: { reasoning_content: scenario + ' 思考 ' + callCount }, finish_reason: null }] },
        { choices: [{ delta: { content: scenario + ' 回复 ' + callCount }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        '[DONE]',
      ])
    }
  }

  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installFixture.toString()})()` })
  await send('Page.navigate', { url: origin })

  // 1. Kimi: multi-turn preserved reasoning + whitespace-only thinking hidden + tool-call empty reasoning guard
  await evaluate('localStorage.setItem("test-scenario", "kimi")')
  await send('Page.reload')
  await type('第一轮提问')
  await click('发送')
  await hasText('Kimi 第一轮正文')
  await hasText('第一轮完整思考')

  await type('第二轮模拟空思考')
  await click('发送')
  await hasText('Kimi 第二轮正文')
  const kimiBodies2 = await evaluate('window.mockBodies')
  const kimiTurn2Assistant = kimiBodies2[1].messages.find((m) => m.role === 'assistant')
  assert.equal(kimiTurn2Assistant.reasoning_content, '第一轮完整思考', 'Kimi Turn 2 must preserve Turn 1 reasoning_content')
  // Whitespace-only thinking on Turn 2 must NOT render an extra 已思考 header
  const thinkCount = await evaluate(`[...document.querySelectorAll('span')].filter(s => s.innerText.includes('已思考')).length`)
  assert.equal(thinkCount, 1, 'Whitespace-only reasoning_content must not render an empty 已思考 block')

  await type('第三轮触发工具')
  await click('发送')
  await hasText('Kimi 工具后正文')
  await hasText('工具后恢复思考')
  const kimiBodies4 = await evaluate('window.mockBodies')
  assert.equal(kimiBodies4.length, 4)
  const turn3Assistants = kimiBodies4[2].messages.filter((m) => m.role === 'assistant')
  assert.equal(turn3Assistants[0].reasoning_content, '第一轮完整思考', 'Turn 1 reasoning still preserved on Turn 3')
  assert.equal(turn3Assistants[1].reasoning_content, undefined, 'Whitespace-only Turn 2 reasoning must NOT be replayed')
  const toolAssistantMsg = kimiBodies4[3].messages.find((m) => m.role === 'assistant' && m.tool_calls)
  assert.equal(typeof toolAssistantMsg.reasoning_content, 'string', 'Kimi thinking model tool call must include reasoning_content')
  assert(toolAssistantMsg.reasoning_content.length > 0, 'Kimi thinking model tool call reasoning_content must be non-empty')
  console.log('PASS kimi multi-turn reasoning preservation, empty thinking UI filter, and tool-call guard')

  // 2. GLM, Qwen, Hunyuan: multi-turn reasoning preservation
  for (const scenario of ['glm', 'qwen', 'hunyuan']) {
    await evaluate('localStorage.setItem("test-scenario",' + JSON.stringify(scenario) + ')')
    await send('Page.reload')
    await type('第一轮')
    await click('发送')
    await hasText(scenario + ' 回复 1')
    await type('第二轮')
    await click('发送')
    await hasText(scenario + ' 回复 2')
    const bodies = await evaluate('window.mockBodies')
    const prevAssistant = bodies[1].messages.find((m) => m.role === 'assistant')
    assert.equal(prevAssistant.reasoning_content, scenario + ' 思考 1', scenario + ' must preserve reasoning_content')
    console.log('PASS ' + scenario + ' preserves reasoning_content across turns')
  }

  // 3. Gemini: must NOT send reasoning_content in multi-turn history
  await evaluate('localStorage.setItem("test-scenario", "gemini")')
  await send('Page.reload')
  await type('第一轮')
  await click('发送')
  await hasText('gemini 回复 1')
  await type('第二轮')
  await click('发送')
  await hasText('gemini 回复 2')
  const geminiBodies = await evaluate('window.mockBodies')
  const geminiAssistant = geminiBodies[1].messages.find((m) => m.role === 'assistant')
  assert.equal(geminiAssistant.reasoning_content, undefined, 'Gemini must NOT receive reasoning_content in history')
  console.log('PASS gemini omits reasoning_content in history')

  // 4. Custom relay: delta.reasoning parsed & replayed
  await evaluate('localStorage.setItem("test-scenario", "custom")')
  await send('Page.reload')
  await type('第一轮')
  await click('发送')
  await hasText('Custom 回复 1')
  await hasText('OpenRouter 思考 1')
  await type('第二轮')
  await click('发送')
  await hasText('Custom 回复 2')
  const customBodies = await evaluate('window.mockBodies')
  assert.equal(customBodies[1].messages.find((m) => m.role === 'assistant').reasoning_content, 'OpenRouter 思考 1')
  console.log('PASS custom relay parses delta.reasoning and preserves reasoning_content')

  // 5. Custom strict relay: rejects reasoning_content -> automatically retries without it
  await evaluate('localStorage.setItem("test-scenario", "custom-strict")')
  await send('Page.reload')
  await type('第一轮')
  await click('发送')
  await hasText('custom-strict 回复 1')
  await type('第二轮')
  await click('发送')
  await hasText('custom-strict 回复 3')
  const strictBodies = await evaluate('window.mockBodies')
  assert.equal(strictBodies.length, 3, 'Expected 1st turn + rejected 2nd turn + retried 2nd turn')
  assert.equal(strictBodies[1].messages.find((m) => m.role === 'assistant').reasoning_content, 'custom-strict 思考 1')
  assert.equal(strictBodies[2].messages.find((m) => m.role === 'assistant').reasoning_content, undefined)
  console.log('PASS strict custom relay falls back cleanly when reasoning_content is rejected')

  // 6. Grok Responses API: parses response.reasoning_text.delta and never injects reasoning_content into input
  await evaluate('localStorage.setItem("test-scenario", "grok")')
  await send('Page.reload')
  await type('第一轮')
  await click('发送')
  await hasText('Grok 回复 1')
  await hasText('Grok 原始思考 1')
  await type('第二轮')
  await click('发送')
  await hasText('Grok 回复 2')
  const grokBodies = await evaluate('window.mockBodies')
  assert(grokBodies[1].input.every((item) => !('reasoning_content' in item)), 'Grok Responses input must not contain reasoning_content')
  console.log('PASS grok parses response.reasoning_text.delta cleanly')

  // 7. Claude: preserves redacted_thinking inside tool loop, omits cross-turn thinking
  await evaluate('localStorage.setItem("test-scenario", "claude")')
  await send('Page.reload')
  await type('第一轮工具')
  await click('发送')
  await hasText('Claude 回复 2')
  await type('第二轮对话')
  await click('发送')
  await hasText('Claude 回复 3')
  const claudeBodies = await evaluate('window.mockBodies')
  const toolAssistantBlocks = claudeBodies[1].messages.find((m) => m.role === 'assistant').content
  assert.deepEqual(toolAssistantBlocks[0], { type: 'redacted_thinking', data: 'enc-redacted-1' }, 'Claude tool loop must preserve redacted_thinking')
  const turn2AssistantBlocks = claudeBodies[2].messages.find((m) => m.role === 'assistant').content
  assert(turn2AssistantBlocks.every((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking'), 'Claude cross-turn history omits thinking blocks')
  console.log('PASS claude preserves redacted_thinking in tool loop and omits cross-turn thinking')

  // 8. Cross-provider switch & manual edit must NOT leak stale reasoning_content
  await evaluate('localStorage.setItem("test-scenario", "glm")')
  await send('Page.reload')
  await type('跨模型切换前')
  await click('发送')
  await hasText('glm 回复 1')
  // Edit the assistant reply manually -> next turn must not replay original reasoning_content
  await waitForButton('编辑 AI 回复')
  await click('编辑 AI 回复')
  await evaluate(`(() => {
    const t = [...document.querySelectorAll('textarea')].find(el => el.getAttribute('aria-label') === '编辑 AI 回复');
    if (!t) throw Error('Edit textarea missing');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '手动改写后的回复');
    t.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await click('保存为新版本')
  await hasText('手动改写后的回复')
  await type('编辑后继续问')
  await click('发送')
  await hasText('glm 回复 2')
  const editBodies = await evaluate('window.mockBodies')
  assert.equal(editBodies[1].messages.find((m) => m.role === 'assistant').reasoning_content, undefined, 'Manually edited assistant reply must not replay stale reasoning_content')
  // Now switch provider from glm -> kimi in the same chat: glm's Turn 2 reasoning_content must not leak to kimi
  await evaluate(`localStorage.setItem('chat-demo:folder:default:chat-demo:selected-model', JSON.stringify({ provider: 'kimi', model: 'kimi-k3' }));
    localStorage.setItem('test-scenario', 'kimi')`)
  // Reload and re-open this session
  await send('Page.reload')
  await hasText('跨模型切换前')
  await evaluate(`Array.from(document.querySelectorAll('div')).find(n => n.children.length === 0 && n.innerText === '跨模型切换前').click()`)
  await hasText('glm 回复 2')
  await type('切到 Kimi 继续问')
  await click('发送')
  await hasText('Kimi 第一轮正文')
  const crossBodies = await evaluate('window.mockBodies')
  const crossAssistants = crossBodies[0].messages.filter((m) => m.role === 'assistant')
  assert(crossAssistants.every((m) => m.reasoning_content === undefined), 'Switching provider must not replay prior provider reasoning_content')
  console.log('PASS manual edit and cross-provider switch omit stale/foreign reasoning_content')

  // 9. Claude Opus 4.6 DeepThink toggle: OFF sends sampling, ON sends adaptive+summarized and omits sampling
  const scopedKey = 'chat-demo:folder:default:chat-demo:'
  await evaluate(`localStorage.setItem('test-scenario', 'claude-46');
    localStorage.setItem('${scopedKey}thinking', 'false');
    localStorage.setItem('${scopedKey}sampling', JSON.stringify({ temperature: 0.7, topK: 40 }))`)
  await send('Page.reload')
  await waitForButton('深度思考')
  await type('关闭思考测试')
  await click('发送')
  await hasText('claude-46 回复 1')
  await click('深度思考')
  await type('开启思考测试')
  await click('发送')
  await hasText('claude-46 回复 2')
  await hasText('Opus 思考摘要 2')
  const [cOff, cOn] = await evaluate('window.mockBodies')
  assert.equal(cOff.thinking, undefined, 'Claude with DeepThink OFF must not send thinking')
  assert.equal(cOff.max_tokens, 8192)
  assert.equal(cOff.temperature, 0.7)
  assert.deepEqual(cOn.thinking, { type: 'adaptive', display: 'summarized' }, 'Claude Opus 4.6 with DeepThink ON must send adaptive + summarized')
  assert.equal(cOn.max_tokens, 16384)
  assert.equal(cOn.temperature, undefined, 'Claude with DeepThink ON must omit temperature')
  assert.equal(cOn.top_k, undefined, 'Claude with DeepThink ON must omit top_k')
  console.log('PASS Claude Opus 4.6 DeepThink toggle sends adaptive+summarized and suppresses sampling')

  // 10. Legacy Claude 4.5 sends enabled + budget_tokens
  await evaluate(`localStorage.setItem('test-scenario', 'claude-legacy'); localStorage.setItem('${scopedKey}thinking', 'true')`)
  await send('Page.reload')
  await type('旧版 Claude 思考')
  await click('发送')
  await hasText('claude-legacy 回复 1')
  await hasText('Opus 思考摘要 1')
  const [cLegacy] = await evaluate('window.mockBodies')
  assert.deepEqual(cLegacy.thinking, { type: 'enabled', budget_tokens: 10240 })
  assert.equal(cLegacy.max_tokens, 16384)
  console.log('PASS legacy Claude 4.5 sends enabled + budget_tokens')

  // 11. Custom-anthropic relay fallback chain: display -> adaptive -> enabled -> strip thinking
  await evaluate(`localStorage.setItem('test-scenario', 'claude-relay-fallback'); localStorage.setItem('${scopedKey}thinking', 'true')`)
  await send('Page.reload')
  await type('测试中转回退')
  await click('发送')
  await hasText('中转回退回复 3')
  await hasText('中转回退思考')
  const fbBodies1 = await evaluate('window.mockBodies')
  assert.deepEqual(fbBodies1[0].thinking, { type: 'adaptive', display: 'summarized' })
  assert.deepEqual(fbBodies1[1].thinking, { type: 'adaptive' })
  assert.deepEqual(fbBodies1[2].thinking, { type: 'enabled', budget_tokens: 10240 })
  await evaluate('window.rejectAllThinking = true')
  await type('测试完全不支持思考的模型')
  await click('发送')
  await hasText('中转回退回复 7')
  const fbBodies2 = await evaluate('window.mockBodies')
  assert.equal(fbBodies2.at(-1).thinking, undefined)
  assert.equal(fbBodies2.at(-1).max_tokens, 8192)
  console.log('PASS custom-anthropic relay gracefully falls back from display -> adaptive -> enabled -> none')
} catch (error) {
  console.error(error)
  throw error
} finally {
  socket?.close()
  browser.kill()
  server.close()
}
