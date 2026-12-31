import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ModelBlocks } from '../../gateway/src/model-blocks.js'
const key = 'sk-local-' + '2'.repeat(48)
const api = 'http://127.0.0.1:8317/v1/'
const requests = []
const wire = []
const commands = []
const recoveryTest = process.env.SINGULA_TEST_RESUME === '1'
const stopOffline = process.env.SINGULA_TEST_STOP_OFFLINE === '1'
let stopped = false
const requestIds = new Set()
let dropPhone
const imageModel = process.env.SINGULA_TEST_IMAGE
const imageCalls = []
export function stubModelApi(gateway, breakRelay) {
  // Evict the test host's cache once before turn three. The real phone
  // transport should supply the missing chunks without duplicating a turn.
  const assemble = ModelBlocks.prototype.assemble
  let evicted = false
  ModelBlocks.prototype.assemble = function (...args) {
    if (!evicted && requests.length === 2) {
      this.clear()
      evicted = true
    }
    return assemble.apply(this, args)
  }
  const attach = gateway.handleConnection.bind(gateway)
  gateway.handleConnection = socket => {
    socket.on('message', bytes => {
      const msg = JSON.parse(bytes.toString())
      commands.push(msg.type)
      if (msg.type === 'recall/request') {
        commands.push('recall/' + msg.action)
        if (msg.action === 'put') {
          for (const { source } of msg.data.items) {
            assert.notEqual(source.messageId, 'hidden')
            assert.notEqual(source.sessionId, 'fixture-2')
          }
        }
      }
      if (msg.type === 'gateway/config') assert.equal(msg.sessionIdleMs, undefined)
      if (msg.type === 'model/request' && msg.operation === 'chat') {
        if (recoveryTest) {
          assert.ok(msg.resumeToken)
          requestIds.add(msg.requestId)
          dropPhone = () => socket.close()
        }
        wire.push({ size: Buffer.byteLength(bytes), delta: !!msg.delta, chunks: msg.delta?.chunks.length })
      }
    })
    attach(socket)
  }
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith(api)) return real(url, init)
    assert.equal(init.headers.authorization, 'Bearer ' + key)
    if (url === api + 'models' && imageModel) return Response.json({ data: [
      'gpt-6.3-astra', 'gpt-image-2', 'codex/gpt-image-2', 'gemini-nano-banana-3',
      'antigravity/gemini-nano-banana-3'].map(id => ({ id })) })
    if (url === api + 'models') return Response.json({ data: (process.env.SINGULA_TEST_CHANNELS
      ? ['gpt-6.3-astra', 'codex/gpt-6.3-astra', 'claude-shared', 'claude/claude-shared',
        'antigravity/claude-shared', 'gemini-example', 'antigravity/gemini-example']
      : ['gpt-6.3-astra']).map(id => ({ id })) })
    const data = JSON.parse(init.body)
    if (imageModel && data.model === imageModel) {
      imageCalls.push(data)
      const chat = imageModel.startsWith('antigravity/')
      assert.equal(url, api + (chat ? 'chat/completions' : 'images/generations'))
      const encoded = process.env.SINGULA_TEST_IMAGE_FILE
        ? (await readFile(process.env.SINGULA_TEST_IMAGE_FILE)).toString('base64')
        : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOZ0AAAAASUVORK5CYII='
      return Response.json(chat ? { choices: [{ message: { images: [{ image_url: {
        url: 'data:image/jpeg;base64,' + encoded,
      } }] } }] } : { data: [{ b64_json: encoded }] })
    }
    assert.equal(url, api + 'chat/completions')
    requests.push(data)
    if (recoveryTest) {
      const turn = requests.length
      assert.notEqual(data.tool_choice, 'none')
      assert.equal(data.messages.filter(m => m.role === 'tool').length, turn - 1)
      const event = (delta, finish_reason = null) =>
        'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
      const end = 'data: [DONE]\n\n'
      const headers = { 'content-type': 'text/event-stream' }
      if (turn === 1 || turn === 13) {
        const drop = dropPhone
        return new Response(new ReadableStream({
          async start(c) {
            const emit = text => c.enqueue(new TextEncoder().encode(text))
            emit(event({content: turn === 1 ? '前半段' : '第十三轮'}))
            await new Promise(resolve => setTimeout(resolve, 240))
            drop()
            if (stopOffline) {
              init.signal.addEventListener('abort', () => { stopped = true; c.close() }, { once:true })
              return
            }
            await new Promise(resolve => setTimeout(resolve, turn === 1 ? 120 : 2200))
            assert(!init.signal.aborted, 'phone disconnect must not cancel generation')
            if (turn === 1) {
              emit(event({content:'后半段'}))
              emit(toolCall())
            } else {
              for (const char of '再次连接后完整收到这段超过十六帧的回答，检查是否重复。') emit(event({content:char}))
              emit(event({content:'续传成功'}, 'stop'))
            }
            emit(end)
            c.close()
          },
        }), { headers })
      }
      function toolCall() {
        if (turn === 5) {
          // Complete the model turn, then lose the socket during a local tool.
          // A following request may only be dispatched once the new peer is ready.
          setTimeout(dropPhone, 80)
          return event({tool_calls:[{id:'read-5',index:0,type:'function',function:{
            name:'code_mode', arguments:JSON.stringify({code:'const t=Date.now(); while(Date.now()-t<230){}; return "local-result-5"'}),
          }}]}, 'tool_calls')
        }
        return event({ tool_calls: [{id:'read-' + turn, index:0, type:'function',
          function:{name:'chat_files_list', arguments:'{"scope":"current"}'}}]}, 'tool_calls')
      }
      return new Response(toolCall() + end, { headers })
    }
    if (imageModel && requests.length === 1) {
      const choice = { delta: { tool_calls: [{
        id: 'generate-boat', index: 0, type: 'function',
        function: { name: 'generate_image', arguments: JSON.stringify({ filename: 'sailboat', prompt: 'Orange sailboat' }) },
      }] }, finish_reason: 'tool_calls' }
      return new Response('data: ' + JSON.stringify({ choices: [choice] }) + '\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    if (process.env.SINGULA_TEST_RECALL && requests.length === 3) {
      const choice = { delta: { tool_calls: [{
        id: 'read-recalled-photo', index: 0, type: 'function',
        function: { name: 'chat_file_read', arguments: JSON.stringify({ file_id: 'photo-1' }) },
      }] }, finish_reason: 'tool_calls' }
      return new Response('data: ' + JSON.stringify({ choices: [choice] }) + '\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const lines = [
      ...(requests.length === 2 || requests.length >= 4 ? [] : [{ delta: { reasoning_content: '网关摘要' + requests.length } }]),
      { delta: { content: '网关' } },
      { delta: { content: ['直通成功', '增量成功', '补块成功', '零用量', '无用量'][requests.length - 1] }, finish_reason: 'stop' },
    ].map(choice => 'data: ' + JSON.stringify({ choices: [{ index: 0, ...choice }] }) + '\n\n')
    if (requests.length < 5) lines.push('data: ' + JSON.stringify({ choices: [], usage: {
      prompt_tokens: 100, completion_tokens: 40, completion_tokens_details: { reasoning_tokens: requests.length === 4 ? 0 : 33 },
    } }) + '\n\n')
    if (breakRelay && requests.length === 1) {
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(lines.splice(0,2).join('')))
          await new Promise(resolve => setTimeout(resolve, 300))
          breakRelay()
          await new Promise(resolve => setTimeout(resolve, 700))
          assert(!init.signal.aborted, 'lost relay cancelled an active WebRTC request')
          controller.enqueue(encoder.encode(lines.join('') + 'data: [DONE]\n\n'))
          controller.close()
        },
      }), { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response(lines.join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  }
}
export async function checkModels({offer, clickText, clickSelector, setValue, waitFor, evaluate, route, send}) {
  const has = text => waitFor(() => evaluate('document.body.innerText.includes(' + JSON.stringify(text) + ')'), text)
  await clickText('打开边栏')
  await clickText('设置')
  assert.equal(await evaluate(`!!document.querySelector('#code-panel, #code-tab, #code-relay-offer, [id$="-code-tab"]') ||
    [...document.querySelectorAll('button')].some(button => button.innerText.trim() === 'Code')`), false)
  await clickText('模型与 API')
  await clickText('聊天模型')
  await setValue('select:has(option[value="custom"])', 'custom')
  await clickText('使用已配对的 Gateway')
  await setValue('#model-gateway-pairing', offer)
  await clickText('连接')
  const connected = () => waitFor(() => evaluate(route === 'relay'
    ? '!!document.querySelector("[data-route=relay]")' : route === 'native'
      ? '!!document.querySelector("[data-route=lan]") && window.relayAttempts === 0'
      : 'window.testDirect?.readyState === "open" && !!document.querySelector("[data-route=lan],[data-route=direct],[data-route=p2p],[data-route=ipv6]")'), route)
  await connected()
  if (route === 'fallback') {
    assert.equal(await evaluate('window.lanAttempts'), 1)
    assert.equal(await evaluate('window.relayAttempts'), 1)
  }
  assert.equal(await evaluate('JSON.stringify(localStorage).includes("sgr1.")'), false)
  await clickText('断开连接')
  await has('已断开')
  await clickText('连接')
  await connected()
  await setValue('[role="dialog"] input[type=password]', key)
  await clickText('获取模型列表')
  await waitFor(() => evaluate('!!document.querySelector(\'option[value="gpt-6.3-astra"]\')'), 'catalog')
  const noReasoningSettings = async () => {
    assert.equal(await evaluate('!!document.querySelector("select[name=reasoning-summary], select[name=reasoning-effort]")'), false)
    assert.equal(await evaluate('document.querySelector("[role=dialog]").innerText.includes("显示思考过程")'), false)
  }
  const channel = 'select[name=model-channel]'
  const catalog = 'select[name=model-catalog]'
  const channels = !!process.env.SINGULA_TEST_CHANNELS
  if (channels) {
    await setValue(channel, 'antigravity')
    assert.deepEqual(await evaluate('Array.from(document.querySelector("select[name=model-catalog]").options, o => o.value)'),
      ['', 'antigravity/claude-shared', 'antigravity/gemini-example'])
    await setValue(catalog, 'antigravity/claude-shared')
    await setValue(channel, 'claude')
    assert.equal(await evaluate('document.querySelector("select[name=model-catalog]").value'), 'claude/claude-shared')
    await setValue(channel, 'codex')
    assert.equal(await evaluate('document.querySelector("select[name=model-catalog]").value'), '')
    await setValue(channel, 'antigravity')
    await setValue(catalog, 'antigravity/claude-shared')
  } else {
    assert.equal(await evaluate('!!document.querySelector("select[name=model-channel]")'), false)
  }
  await noReasoningSettings()
  await clickText('保存并切换')
  await has('已切换')
  if (imageModel) {
    assert.deepEqual(await evaluate('Array.from(document.querySelector("select[name=model-catalog]").options, o => o.value)'), ['', 'gpt-6.3-astra'])
    await clickText('返回上一级')
    await clickText('生图模型')
    await setValue('select[name=image-provider]', 'gateway')
    const selector = 'select[name=gateway-image-model]'
    await waitFor(() => evaluate('document.querySelector("select[name=gateway-image-model]")?.options.length === 3'), 'image catalog')
    await setValue(selector, imageModel)
    await clickText('保存并启用此通道')
    await has('当前生图通道')
    await clickText('关闭')
    await clickText('收起边栏')
    await setValue('textarea:not(#gateway-prompt)', '请画一艘小船')
    await clickText('发送')
    await has('网关增量成功')
    assert.equal(imageCalls.length, 1)
    assert.ok(requests[0].tools.some(tool => tool.function.name === 'generate_image'))
    assert.ok(JSON.stringify(requests[1].messages).includes('Attached sailboat.'))
    assert.deepEqual(requests[0].tools, requests[1].tools)
    assert.deepEqual(requests[0].messages, requests[1].messages.slice(0, requests[0].messages.length))
    assert.equal(JSON.stringify(requests[1].messages).includes('base64,'), false)
    console.log('PASS Gateway image picker, shared key, generated attachment and stable tool continuation', imageModel)
    return
  }
  if (process.env.SINGULA_TEST_RECALL) {
    const { checkRecall } = await import('./semantic-recall-browser.mjs')
    return checkRecall({ clickText, clickSelector, setValue, waitFor, evaluate, has, requests, commands, send })
  }
  await clickText('关闭')
  await clickText('收起边栏')
  const effortButton = 'button[aria-label=推理强度]'
  await clickSelector(effortButton)
  await clickText('中')
  await waitFor(() => evaluate('document.querySelector("button[aria-label=推理强度]")?.innerText.trim() === "中"'), 'home effort')
  await clickSelector(effortButton)
  await waitFor(() => evaluate('!!document.querySelector("[aria-label=推理强度] [role=switch][aria-checked=true]")'), 'auto summary')
  for (const width of [320, 360, 390, 430]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 830, deviceScaleFactor: 2, mobile: true })
    await waitFor(() => evaluate(`(() => {
      const nodes = ['button[aria-label=推理强度]', 'button[aria-label=切换模型]', '[role=dialog][aria-label=推理强度]']
      const send = document.querySelector('button[aria-label=发送]')?.getBoundingClientRect()
      const model = document.querySelector(nodes[1])?.getBoundingClientRect()
      if (!send || !model || Math.abs(send.y - model.y) > 2 || send.right > innerWidth) return false
      if (document.querySelector('#chat-panel button[aria-label=聊天文件]')) return false
      return nodes.every(s => {
        const r = document.querySelector(s)?.getBoundingClientRect()
        return r && r.left >= 0 && r.right <= innerWidth && r.width >= 40 && r.top >= 0 && r.bottom <= innerHeight
      })
    })()`), 'mobile layout ' + width)
    if (process.env.SINGULA_REASONING_PREVIEW && width === 390) {
      const { writeFile } = await import('node:fs/promises')
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      await writeFile('build/reasoning-preview.png', Buffer.from(data, 'base64'))
    }
  }
  await clickText('中')
  const history = '普通对话测试🌙'.repeat(1200)
  await setValue('textarea:not(#gateway-prompt)', history)
  await clickText('发送')
  if (recoveryTest) {
    if (stopOffline) {
      await has('正在重连电脑')
      await clickSelector('button[aria-label="停止生成"]')
      await waitFor(() => stopped, 'cancel delivered on reconnect')
      assert.equal(commands.filter(c => c === 'model/resume').length, 0)
      assert.equal(commands.filter(c => c === 'model/cancel').length, 1)
      assert.equal(requests.length, 1)
      console.log('PASS offline stop cancels on reconnect without resuming or resubmitting')
      return
    }
    await has('第十三轮再次连接后完整收到这段超过十六帧的回答，检查是否重复。续传成功')
    assert.equal(requests.length, 13)
    assert.equal(commands.filter(c => c === 'model/resume').length, 2)
    assert.equal(requestIds.size, 13)
    assert.equal(wire.length, 14, 'turn three repairs an intentionally evicted block before dispatch')
    assert.equal(requests[1].messages.find(m => m.tool_calls)?.content, '前半段后半段')
    const last = requests.at(-1).messages.filter(m=>m.role==='tool')
    assert.equal(last[4].content, 'local-result-5')
    assert.deepEqual(last.map(m=>m.tool_call_id), Array.from({length:12},(_,i)=>'read-'+(i+1)))
    console.log('PASS 12 tool rounds, 3 disconnects (completed, between turns, active), exactly 13 upstream dispatches')
    return
  }
  await has('网关直通成功')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].model, channels ? 'antigravity/claude-shared' : 'gpt-6.3-astra')
  assert.equal(requests[0].stream, true)
  assert.equal(requests[0].include_reasoning, true)
  assert.equal(requests[0].reasoning_effort, 'medium')
  await has('网关摘要1')
  await setValue('textarea:not(#gateway-prompt)', '下一轮')
  await clickSelector(effortButton)
  await clickText('超高')
  await clickText('发送')
  await has('网关增量成功')
  assert.equal(requests.length, 2)
  if (route === 'detach') {
    assert.equal(await evaluate('window.testDirect?.readyState'), 'open')
    assert.equal(await evaluate('window.relayAttempts'), 2, 'no reconnect during reply or follow-up')
    assert.equal(commands.filter(command => command === 'hello').length, 2)
    console.log('PASS mid-stream relay disconnect, original WebRTC channel delivers final text and a second turn')
    return
  }
  assert.equal(requests[1].include_reasoning, true)
  assert.equal(requests[1].reasoning_effort, 'xhigh')
  assert.deepEqual(requests[1].tools, requests[0].tools)
  assert.deepEqual(requests[1].messages.slice(0, requests[0].messages.length), requests[0].messages)
  await has('推理 33 Token · 未返回摘要')
  assert.equal(wire.length, 2)
  assert.ok(wire.every(item => item.delta))
  assert.ok(wire[1].size < wire[0].size / 2, JSON.stringify(wire))
  assert.ok(JSON.stringify(requests[1].messages).includes(history))
  assert.ok(JSON.stringify(requests[1].messages).includes('下一轮'))
  console.log('PASS', route, 'paired UI, model list and two streamed turns', JSON.stringify(wire))
  await clickSelector(effortButton)
  await clickSelector('[role=dialog][aria-label=推理强度] [role=switch][aria-checked=true]')
  await clickText('低')
  await clickText('打开边栏')
  await clickText('设置')
  await clickText('模型与 API')
  await clickText('聊天模型')
  await waitFor(() => evaluate('!!document.querySelector("select[name=model-catalog]")'), 'saved catalog')
  await noReasoningSettings()
  if (channels) {
    assert.equal(await evaluate('document.querySelector("select[name=model-channel]").value'), 'antigravity')
    await setValue(channel, 'claude')
  }
  await clickText('保存并切换')
  await has('已切换')
  await clickText('关闭')
  await clickText('收起边栏')
  await waitFor(() => evaluate('document.querySelector("button[aria-label=推理强度]")?.innerText.trim() === "低"'), 'saved effort')
  await setValue('textarea:not(#gateway-prompt)', '缓存已清空')
  await clickText('发送')
  await has('网关补块成功')
  assert.equal(wire.length, 4)
  assert.equal(requests.length, 3)
  if (channels) {
    assert.equal(requests[1].model, 'antigravity/claude-shared')
    assert.equal(requests[2].model, 'claude/claude-shared')
    console.log('PASS same model pinned separately to Antigravity and Claude Code')
  }
  assert.equal(requests[2].include_reasoning, false)
  assert.equal(requests[2].reasoning_effort, 'low')
  assert.equal(await evaluate('document.body.innerText.includes("网关摘要3")'), false)
  assert.deepEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages)
  assert.deepEqual(requests[2].tools, requests[1].tools)
  console.log('PASS summary visibility and effort independent of cached messages and tools')
  assert.ok(JSON.stringify(requests[2].messages).includes(history))
  assert.ok(wire[3].size > wire[2].size)
  console.log('PASS', route, 'cache miss recovered with a single upstream dispatch')
  await clickSelector(effortButton)
  await clickSelector('[role=dialog][aria-label=推理强度] [role=switch][aria-checked=false]')
  await clickText('高')
  await setValue('textarea:not(#gateway-prompt)', '零推理')
  await clickText('发送')
  await has('本次推理用量为 0 Token')
  assert.equal(requests[3].reasoning_effort, 'high')
  assert.equal(requests[3].include_reasoning, true)
  await setValue('textarea:not(#gateway-prompt)', '无统计')
  await clickText('发送')
  await has('本次未返回思考摘要')
  console.log('PASS mobile Gateway effort selector, summary, missing summary, zero and unknown reasoning usage')
  await send('Page.addScriptToEvaluateOnNewDocument', { source:
    `window.AndroidModelGateway.saved = () => ${JSON.stringify(offer)}` })
  const opens = commands.filter(command => command === 'gateway/config').length
  await send('Page.reload')
  await waitFor(() => commands.filter(command => command === 'gateway/config').length > opens, 'auto-connect')
  assert.equal(commands.some(command => /^(agents|sessions?|workspace)\//.test(command)), false)
  console.log('PASS chat-only pairing, reconnect, encrypted storage restore, no Code session commands')
  if (channels) {
    await clickText('打开边栏')
    await clickText('设置')
    await clickText('模型与 API')
    await clickText('聊天模型')
    await clickText('改用 HTTPS 地址')
    await noReasoningSettings()
    await setValue('[role=dialog] input[type=url]', 'https://custom.example.invalid/v1')
    await setValue('[role=dialog] input[spellcheck=false]:not([type])', 'direct-model')
    await clickText('保存并切换')
    await has('已切换')
    await clickText('关闭')
    await clickText('收起边栏')
    await clickSelector(effortButton)
    await clickSelector('[role=dialog][aria-label=推理强度] [role=switch][aria-checked=false]')
    await clickText('低')
    await clickSelector(effortButton)
    await waitFor(() => evaluate('!!document.querySelector("[aria-label=推理强度] [role=switch][aria-checked=true]")'), 'direct summary')
    console.log('PASS direct custom provider has chat-only reasoning controls')
  }
}
