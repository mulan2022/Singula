import assert from 'node:assert/strict'

// Run last in request-capture-providers, with an isolated browser profile.
export async function testReplyStreams({ evaluate, click, type, hasText, waitForButton }) {
  const install = () => {
    const fetch = window.fetch
    const timeout = window.setTimeout
    const now = Date.now
    let elapsed = 0
    Date.now = () => now() + elapsed
    window.setTimeout = (callback, ms, ...args) => {
      if (ms === 15_000) return timeout(callback, 50, ...args)
      if (ms === 180_000 && ['connect', 'idle'].includes(window.scenario)) {
        return timeout(() => { elapsed += ms; callback(...args) }, 500)
      }
      return timeout(callback, ms, ...args)
    }
    window.calls = 0
    window.cancelled = 0
    window.fetch = async (url, init) => {
      if (init?.method !== 'POST') return fetch(url, init)
      window.calls++
      const scenario = window.scenario
      if (scenario === 'connect') {
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
      }
      const body = new ReadableStream({
        start(controller) {
          const emit = value => controller.enqueue(new TextEncoder().encode('data: ' + value + '\n\n'))
          if (scenario === 'background') {
            Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
            document.dispatchEvent(new Event('visibilitychange'))
            for (const content of ['后台收到', '完整的', '三段文字']) {
              emit(JSON.stringify({ choices: [{ delta: { content } }] }))
            }
            timeout(() => {
              delete document.visibilityState
              document.dispatchEvent(new Event('visibilitychange'))
            }, 150)
            window.finishBackground = () => { emit('[DONE]'); controller.close() }
            return
          }
          if (scenario === 'empty') emit('[DONE]')
          if (scenario === 'snapshot') {
            emit(JSON.stringify({ choices: [{ message: { content: '整段返回的正文' }, finish_reason: 'stop' }] }))
          }
          if (scenario === 'completed' || scenario === 'both') {
            const text = scenario === 'both' ? '这段只出现一次' : '结束事件里的正文'
            if (scenario === 'both') emit(JSON.stringify({ type: 'response.output_text.delta', delta: text }))
            emit(JSON.stringify({ type: 'response.completed', response: { output: [
              { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
            ] } }))
          }
          if (scenario === 'partial' || scenario === 'finish') {
            const content = scenario === 'partial' ? '第一段保留下来' : '完整正文已到达'
            emit(JSON.stringify({ choices: [{ delta: { content } }] }))
          }
          if (scenario === 'finish') {
            emit(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }))
          } else if (scenario === 'idle' || scenario === 'stop') {
            emit('{"type":"ping"}')
          } else {
            controller.close()
          }
        },
        cancel() { window.cancelled++ },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
  }
  await evaluate('(' + install.toString() + ')()')
  let calls = 0
  for (const [scenario, notice] of [
    ['closed', '还没收到回复，连接就中断了'],
    ['empty', '模型结束了本轮生成'],
    ['partial', '回复中断，已保留收到的内容'],
    ['snapshot', '整段返回的正文'],
    ['completed', '结束事件里的正文'],
    ['both', '这段只出现一次'],
    ['connect', '等待接口响应超时'],
    ['idle', '长时间没有收到新的生成内容'],
    ['stop', '回复已停止，尚未收到内容'],
    ['background', '后台收到完整的三段文字'],
    ['finish', '完整正文已到达'],
  ]) {
    await evaluate('window.scenario = ' + JSON.stringify(scenario))
    await type('测试 ' + scenario)
    await click('发送')
    if (scenario === 'stop') {
      await hasText('正在等待模型回复')
      await click('停止生成')
    }
    await hasText(notice)
    if (scenario === 'background') await evaluate('window.finishBackground()')
    if (scenario === 'partial') await hasText('第一段保留下来')
    await waitForButton('重新生成')
    if (scenario === 'both') assert.equal(await evaluate('document.body.innerText.split("这段只出现一次").length'), 2)
    assert.equal(await evaluate('window.calls'), ++calls)
    console.log('PASS reply stream', scenario)
  }
  assert.equal(await evaluate('window.cancelled'), 3)
}
