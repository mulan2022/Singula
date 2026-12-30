import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const route = process.env.DREAM_API || 'deepseek'
const profiles = {
  custom: {model:'custom-fixture',models:['custom-fixture','gpt-image-1'],base:'https://fixture.invalid/v1',reasoning:{effort:'medium'}},
  'custom-anthropic': {model:'claude-relay-fixture',base:'https://relay.invalid/v1',anthropicAuth:'bearer'},
  claude: {model:'claude-official-fixture'},
  openai: {model:'gpt-responses-fixture'},
  qwen: {model:'qwen-fixture'},
  hunyuan: {model:'hy-role-fixture',models:['hy-role-fixture']},
}
for (const [key,item] of Object.entries(profiles)) item.apiKey = 'fake-key-'+key
const expectedModel = route === 'deepseek' ? 'deepseek-flash' : profiles[route].model
const requestsByRoute = []
const contents = body => body.input ?? (body.messages[0]?.role === 'system' ? body.messages.slice(1) : body.messages)
const dreamRequest = body => String(body.system ?? body.instructions ?? body.messages?.[0]?.content).includes('[mem-dream:')
const firstInput = body => {
  const first = contents(body)[0].content
  return JSON.parse(typeof first === 'string' ? first : first[0].text)
}
const bundledWeb = resolve(process.argv[2] || 'dist')
const scripts = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((request, response) => {
  const name = new URL(request.url, 'http://127.0.0.1').pathname
  const path = resolve(bundledWeb, '.' + (name === '/' ? '/index.html' : name))
  try {
    if (!path.startsWith(bundledWeb + sep)) throw Error('Invalid path')
    response.setHeader('Content-Type', scripts[extname(path)] || 'application/octet-stream')
    response.setHeader('Content-Security-Policy',
      "script-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; connect-src 'self' https://api.deepseek.com https://cn-beijing.maas.qianwenaiapi.com")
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
  const progress = []
  const transform = (body) => {
    requests.push(body)
    if (!dreamRequest(body)) return sse('测试会话','明白了')
    const input = firstInput(body)
    const round = (contents(body).length + 1) / 2
    if (round <= 2) {
      const card = round === 1 ? '别名乙' : '实体62'
      const call = {name:'mem_entity',arguments:JSON.stringify({name:card})}
      if (body.input) return events([{type:'response.completed',response:{output:[
        {type:'function_call',call_id:'read-'+round,...call},
      ]}}])
      if (!body.system) return events([{choices:[{finish_reason:'tool_calls',delta:{
        tool_calls:[{index:0,id:'read-'+round,type:'function',function:call}],
      }}]}])
      return events([
        { type: 'message_start', message: {} },
        { type: 'content_block_start', index: 0, content_block: {
          type: 'tool_use', id: 'read-' + round, name: 'mem_entity', input: {},
        } },
        { type: 'content_block_delta', index: 0, delta: {type:'input_json_delta', partial_json:'{"name":'} },
        { type: 'content_block_delta', index: 0, delta: {type:'input_json_delta', partial_json:JSON.stringify(card)+'}'} },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        { type: 'message_stop' },
      ])
    }
    const source = input.turns?.[0].source ?? input.findings[0].source
    const entity = {name:'B', source, text:'新内容'}
    const output = JSON.stringify(input.turns
      ? { findings:[{section:'entity',...entity}], digest:'已处理' }
      : { sections:{}, observations:[], entities:[{...entity, replace:'结尾标志'}] })
    if (body.input) return events([{type:'response.output_text.delta',delta:output},{type:'response.completed',response:{output:[]}}])
    if (!body.system) return events([{choices:[{finish_reason:'stop',delta:{content:output}}]}])
    return sse('',output)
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
      const bridge = request.url.includes('/_provider_api/')
        ? await evaluate('window.sent['+Number(request.url.split('/').at(-1))+']') : undefined
      if (bridge) requestsByRoute.push(bridge)
      const body = JSON.parse(bridge?.body ?? request.postData)
      content = transform(body)
      if (dreamRequest(body)) {
        await pause(160)
        progress.push(await pageText())
      }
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
  const hasText = (text) => waitFor(async () => (await pageText()).includes(text)).catch(() => {throw Error('Missing: '+text)})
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
    await waitForButton('打开边栏')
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
    width: 384, height: 792, deviceScaleFactor: 1, mobile: true,
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Fetch.enable', { patterns: [
    { urlPattern: 'https://api.deepseek.com/anthropic/v1/messages' },
    { urlPattern: origin+'/_provider_api/*' },
  ] })

  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.sent=[]
    window.AndroidProviderApi={
      prepare(url,method,headers,body){return String(window.sent.push({url,headers:JSON.parse(headers),body})-1)},
      cancel(){}
    }
    if (!sessionStorage.getItem('seeded')) localStorage.setItem('chat-demo:api-key','mock-key')
    sessionStorage.setItem('seeded','true')
    localStorage.setItem('chat-demo:provider-profiles',JSON.stringify(${JSON.stringify(profiles)}))
    localStorage.setItem('chat-demo:locale','zh-CN')
    localStorage.setItem('chat-demo:chat-memory',JSON.stringify({enabled:true,autoDream:false,
      sections:{personal:'本月喜欢B'},
      entities:[...Array.from({length:63},(_,i)=>({name:'实体'+i,text:'实体内容'+i,source:'old:'+i,aliases:[]})),
        {name:'B',aliases:['别名乙'],text:'长文'.repeat(400)+'结尾标志',source:'old:b'}],
      observations:Array.from({length:64},(_,i)=>({text:'观察'+i,source:'old:'+i,confidence:'observed'}))
    }))
  ` })
  await send('Page.navigate',{url:origin})
  try {
    await type('B 的新内容和实体62有关。')
    await pause(350)
    await click('发送')
    await hasText('明白了')
    if (process.env.SINGULA_TEST_BACK === '1') {
      const { checkAndroidBack } = await import('./android-back.mjs')
      await checkAndroidBack({ evaluate, waitFor, click, waitForButton, type, hasText })
    }
    await waitForButton('打开边栏')
    await click('打开边栏')
    await waitForButton('设置')
    await click('设置')
    await waitForButton('聊天记忆')
    await pause(500)
    const openMemory = () => evaluate("document.querySelector('[role=dialog] button[aria-label=聊天记忆]').click()")
    const back = async () => {
      await click('返回上一级')
      await pause(80)
    }
    await openMemory()
    await waitForButton('Dream')
    if (route === 'deepseek') {
      await send('Emulation.setDeviceMetricsOverride', {width:320,height:620,deviceScaleFactor:1,mobile:true})
      const page = "document.querySelector('[data-settings-page]')"
      await waitFor(() => evaluate(`${page}.scrollHeight - ${page}.clientHeight > 60`))
      assert.equal(await evaluate(`${page}.scrollWidth - ${page}.clientWidth`), 0)
      await evaluate(`${page}.scrollTop = 60`)
      await click('语义召回')
      await waitFor(() => evaluate(`${page}.dataset.settingsPage === 'semantic'`))
      assert.equal(await evaluate(`${page}.scrollTop`), 0)
      await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
      await waitFor(() => evaluate(`${page}.dataset.settingsPage === 'memory' && ${page}.scrollTop === 60`))
      await send('Emulation.setDeviceMetricsOverride', {width:384,height:792,deviceScaleFactor:1,mobile:true})
      console.log('PASS mobile settings drill-down, Escape and scroll restoration')
      const editor = 'textarea[aria-label="编辑记忆正文"]'
      await click('常驻记忆')
      const pinned = '常驻内容'.repeat(3000) + '末尾校验'
      await waitFor(() => evaluate(`!!document.querySelector('${editor}')`))
      assert.equal(await evaluate(`document.querySelector('${editor}').maxLength`), -1)
      await evaluate(`document.querySelector('${editor}').focus()`)
      await send('Input.insertText', { text: pinned })
      await hasText(pinned.length + ' 字')
      await click('保存记忆')
      await hasText('记忆已保存')
      await back()
      await click('分节记忆')
      await waitForButton('个人背景')
      await click('个人背景')
      await waitFor(() => evaluate(`!!document.querySelector('${editor}')`))
      assert.equal(await evaluate(`document.querySelector('${editor}').maxLength`), 2000)
      await back()
      await back()
      await click('常驻记忆')
      await waitFor(() => evaluate(`!!document.querySelector('${editor}')`))
      assert.equal(await evaluate(`document.querySelector('${editor}').value`), pinned)
      await back()
      console.log('PASS long pinned edit and save, section limit unchanged')
    }
    await click('Dream')
    await waitForButton('选最近 10 个')
    const picker = 'select[aria-label="记忆整理模型"]'
    const choices = await evaluate(`[...document.querySelector('${picker}').options].map(o=>o.textContent)`)
    assert(choices.some(s=>s.includes('deepseek-flash')))
    assert(!choices.some(s=>s.includes('gpt-image') || s.includes('hy-role') || s.includes('fake-key')))
    assert(choices.some(s=>s.includes(expectedModel)))
    if (route !== 'deepseek') {
      await evaluate(`(() => {
        const select = document.querySelector('${picker}')
        select.selectedIndex = [...select.options].findIndex(o=>o.textContent.includes('${expectedModel}'))
        select.dispatchEvent(new Event('change',{bubbles:true}))
      })()`)
      const saved = await evaluate("localStorage.getItem('chat-demo:folder:default:chat-demo:dream-model')")
      assert.equal(JSON.parse(saved).model,expectedModel)
      assert(!saved.includes('fake-key-'))
      assert.equal(await evaluate("localStorage.getItem('chat-demo:folder:default:chat-demo:selected-model')"),null)
      await evaluate("localStorage.removeItem('chat-demo:folder:default:chat-demo:api-key'); localStorage.removeItem('chat-demo:api-key')")
      await send('Page.reload')
      // With the chat key removed, startup opens Data management directly.
      await waitFor(() => evaluate("!!document.querySelector('[data-settings-page=data]')"))
      await back()
      await openMemory()
      await waitForButton('Dream')
      await click('Dream')
      await waitForButton('选最近 10 个')
      assert(await evaluate(`document.querySelector('${picker}').selectedOptions[0].textContent.includes('${expectedModel}')`))
    }
    await click('选最近 10 个')
    await waitForButton('现在运行 Dream')
    await click('现在运行 Dream')
    await hasText('Dream 已更新聊天记忆')
    const agent = requests.filter(body => dreamRequest(body))
    assert.equal(agent.length,6)
    assert.equal(requests.length,7)
    assert(!JSON.stringify(requests[0]).includes('结尾标志'))
    assert.equal(requestsByRoute.length,route==='deepseek'?0:6)
    for(const {url,headers} of requestsByRoute) {
      const expected = profiles[route].apiKey
      assert.equal(route==='claude' ? headers['x-api-key'] : headers.authorization,route==='claude'?expected:'Bearer '+expected)
      if(profiles[route].base) assert(url.startsWith(profiles[route].base+'/'))
    }
    for (const [i,body] of agent.entries()) {
      assert.equal(body.model, expectedModel)
      const input = firstInput(body)
      assert.equal(input.entityCatalog.length,64)
      assert(input.entityCatalog.every(item=>!('text' in item)))
      assert.deepEqual(body.tools.map(tool=>tool.name??tool.function.name),['mem_entity'])
      assert(!JSON.stringify(body).includes('实体内容61'))
      const round = i % 3
      const history = contents(body)
      assert.equal(history.length,round * 2 + 1)
      if(route==='custom') assert.equal(body.reasoning_effort,'medium')
      if(route==='claude') assert.equal(body.cache_control.type,'ephemeral')
      if(route==='custom-anthropic') assert.equal(history[0].content[0].cache_control.type,'ephemeral')
      if (round === 0) {
        assert(!JSON.stringify(body).includes('结尾标志'))
      } else {
        const prev = agent[i-1]
        assert.equal(body.system,prev.system)
        assert.deepEqual(body.tools,prev.tools)
        const withoutCache = list => JSON.parse(JSON.stringify(list,(k,v)=>k==='cache_control'?undefined:v))
        assert.deepEqual(withoutCache(history.slice(0,-2)),withoutCache(contents(prev)))
        const result = history.at(-1)
        assert.equal(result.tool_call_id ?? result.call_id ?? result.content[0].tool_use_id,'read-'+round)
        assert(JSON.stringify(result).includes(round===1 ? '结尾标志' : '实体内容62'))
      }
    }
    assert(progress.some(t=>t.includes('提取会话') && t.includes('已查阅 2 张卡片')))
    assert(progress.some(t=>t.includes('合并记忆') && t.includes('已查阅 2 张卡片')))
    await back()
    await click('分节记忆')
    await waitForButton('个人背景')
    await click('个人背景')
    await hasText('别名乙')
    await evaluate("[...document.querySelectorAll('details summary')].find(el=>el.textContent.includes('别名乙')).click()")
    await waitFor(() => evaluate("[...document.querySelectorAll('details[open] p')].find(el=>el.textContent.includes('长文'))?.innerText.includes('新内容')"))
    const text = await evaluate("[...document.querySelectorAll('details[open] p')].find(el=>el.textContent.includes('长文')).innerText")
    assert(text.includes('长文'.repeat(400)+'新内容'))
    assert(!text.includes('结尾标志'))
    console.log('PASS '+route+' Dream UI: 64-card catalog, 6 SSE requests, alias lookup, stable prefixes, progress, precise correction')
  } catch (error) {
    console.error(await evaluate("[...document.querySelectorAll('details')].map(d=>[d.open,d.innerText.slice(0,18),d.textContent.slice(-15)])"))
    console.error(await pageText(), JSON.stringify(diagnostics).slice(0, 1600))
    throw error
  }
} finally {
  socket?.close()
  browser.kill()
  server.close()
}
