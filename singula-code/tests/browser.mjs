import assert from 'node:assert/strict'

export async function checkContinuity({ offer, fixture, setValue, clickText, clickSelector, waitFor, evaluate, codexInputs, route, send, resumeCount }) {
  if (process.env.SINGULA_TEST_ACTIVITY === '1') {
    const { checkActivity } = await import('./activity.mjs')
    return checkActivity({ offer, fixture, setValue, clickText, clickSelector, waitFor, evaluate, send })
  }
  if (process.env.SINGULA_TEST_VIEWER === '1') {
    const { checkViewer } = await import('./viewer.mjs')
    return checkViewer({ offer, fixture, setValue, clickText, clickSelector, waitFor, evaluate, send })
  }
  const ui = process.env.SINGULA_TEST_THEME
    ? await (await import('./contrast.mjs')).startCheck({ send, evaluate, waitFor }) : undefined
  if (ui) {
    await setValue('#code-relay-offer', 'sgr1.demo-pairing')
    await ui.capture('pairing')
  }
  await setValue('#code-relay-offer', offer)
  if (process.env.SINGULA_TEST_RECOVERY === '1') {
    const saved = { sessionId: '90693da4-5041-4784-ba18-0f936296fea5', nativeSessionId: 'title-codex',
      agentId: 'codex', cwd: fixture, entries: [{ id: 'm', role: 'assistant', text: 'saved answer' }], updatedAt: Date.now() }
    await evaluate("localStorage.setItem('singula:gateway-session-v1', " + JSON.stringify(JSON.stringify(saved)) + ")")
    await clickText('连接')
    await waitFor(() => evaluate("document.body.innerText.includes('已停止恢复')"), 'restore stopped')
    await evaluate("for(let i=0;i<5;i++) document.dispatchEvent(new Event('visibilitychange'))")
    await new Promise(resolve => setTimeout(resolve, 600))
    assert.equal(resumeCount(), 1)
    assert.match(await evaluate('document.body.innerText'), /saved answer/)
    await clickText('重试恢复')
    await waitFor(() => resumeCount() === 2, 'user retry')
    await waitFor(() => evaluate("document.body.innerText.includes('已停止恢复')"), 'restore still stopped')
    await setValue('[data-testid=switch-harness]', 'claude')
    await waitFor(() => evaluate("document.querySelector('#gateway-agent')?.value === 'claude'"), 'switch after failure')
    await setValue('#gateway-cwd', fixture)
    await clickText('加载')
    await waitFor(() => evaluate("document.body.innerText.includes('取消创建')"), 'slow Claude start')
    const start = Date.now()
    await setValue('#gateway-agent', 'codex')
    await clickText('加载')
    await clickSelector('#gateway-prompt')
    assert.ok(Date.now() - start < 3600)
    await new Promise(resolve => setTimeout(resolve, 4200))
    assert.equal(await evaluate("document.querySelector('[data-testid=switch-harness]')?.value"), 'codex')
    assert.equal(await evaluate("!!document.querySelector('[role=alert]')"), false)
    console.log('PASS single restore attempt, manual retry, leave pending Claude and ignore late failure')
    return
  }
  await clickText('连接')
  if (process.env.SINGULA_TEST_COLD_LAN === '1') {
    if (route === 'wan') {
      await waitFor(() => evaluate("document.body.innerText.includes('等待局域网直连')"), 'waiting for LAN')
      await new Promise(resolve => setTimeout(resolve, 2400))
      assert.equal(await evaluate('window.opens'), 0)
      assert.equal(await evaluate('document.querySelector("#gateway-agent")?.options.length'), 0)
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 830, deviceScaleFactor: 1, mobile: false })
      await setValue('[data-testid=route-policy]', 'auto')
    }
    await setValue('#gateway-agent', 'codex')
    await setValue('#gateway-cwd', fixture)
    await clickText('加载')
    await clickSelector('#gateway-prompt')
    const expected = route === 'wan' ? 'p2p' : 'lan'
    await waitFor(() => evaluate("document.querySelector('[data-testid=gateway-route]')?.dataset.route === '" + expected + "'"), 'cold route')
    assert.equal(await evaluate("document.querySelector('[data-testid=gateway-route]').value"), route === 'wan' ? 'auto' : 'fixed')
    console.log('PASS cold route', expected)
    return
  }
  await setValue('#gateway-agent', 'codex')
  if (process.env.SINGULA_TEST_WATCH === '1') {
    await clickSelector('[data-testid="gateway-history-tab"]')
    await clickSelector('[data-testid="gateway-history-busy-codex"]')
    await waitFor(() => evaluate('!!document.querySelector(".history-watch")'), 'read-only monitor')
    assert.match(await evaluate('document.body.innerText'), /占用期间依然能看历史正文/u)
    assert.equal(await evaluate('!!document.querySelector("#gateway-prompt")'), false)
    await clickText('接着聊')
    await waitFor(() => evaluate("document.body.innerText.includes('另一端的 Codex 正在使用这条会话。')"), 'writer lock')
    await setValue('.history-watch select', 'claude')
    await waitFor(() => evaluate("document.body.innerText.includes('首次发送')"), 'provider handoff notice')
    await clickText('新开并接续')
    await waitFor(() => evaluate("document.querySelector('[data-testid=switch-harness]')?.value === 'claude'"), 'branched')
    assert.match(await evaluate('document.body.innerText'), /占用期间依然能看历史正文/u)
    assert.equal(await evaluate('document.querySelector("#gateway-prompt").disabled'), false)
    console.log('PASS live watch, locked source and explicit cross-harness handoff')
    return
  }
  await setValue('#gateway-cwd', fixture)
  await ui?.capture('selection')
  await clickText('加载')
  if (process.env.SINGULA_TEST_LAN_LOCK === '1') {
    const sel = '[data-testid=gateway-route]'
    const state = () => evaluate("document.querySelector('[data-testid=gateway-route]')?.dataset.route")
    const ready = name => waitFor(async () => (await state()) === name, name)
    await ready('lan')
    await setValue('#gateway-prompt', 'draft remains')
    await setValue(sel, 'relay')
    await ready('relay')
    await setValue(sel, 'fixed')
    await ready('lan')
    assert.equal(await evaluate("localStorage.getItem('singula.code.route-policy.v1')"), 'fixed')
    await evaluate(`window.seenRoutes = []; window.addEventListener('singula-code-route', () => {
      requestAnimationFrame(() => window.seenRoutes.push(document.querySelector('[data-testid=gateway-route]')?.dataset.route))
    }); window.testDirect.close()`)
    await ready('waiting-lan')
    assert.equal(await evaluate("document.querySelector('#gateway-prompt').form.querySelector('button[type=submit]').disabled"), true)
    await ready('lan')
    assert.equal(await evaluate("window.seenRoutes.includes('relay') || window.seenRoutes.includes('p2p')"), false)
    assert.equal(await evaluate("document.querySelector('#gateway-prompt').value"), 'draft remains')
    await clickText('发送')
    await waitFor(() => evaluate('window.completed.length === 1'), 'LAN prompt')
    await setValue(sel, 'auto')
    await ready('lan')
    assert.equal(codexInputs.length, 1)
    console.log('PASS pinned relay, fixed LAN disconnect and direct reconnection, no relay fallback, draft, auto')
    return
  }
  await clickSelector('[data-project-memory] summary')
  assert.ok(await evaluate('document.querySelector("[data-project-memory]").innerText.includes("default/fixture")'))
  await clickSelector('input[name=updates]')
  await setValue('textarea[name=note]', 'project-blue')
  await ui?.capture('memory')
  await clickText('保存备注')
  await waitFor(() => evaluate('!document.querySelector("[data-testid=switch-harness]").disabled'), 'saved')
  await clickSelector('[data-project-memory] summary')
  await setValue('#gateway-prompt', 'first-task')
  await clickText('发送')
  await waitFor(() => evaluate('window.completed.length === 1'), 'codex completed')
  assert.match(codexInputs[0], /project-blue/)
  assert.match(codexInputs[0], /fixture-context/)
  await waitFor(() => evaluate('document.querySelector("[data-project-memory]").textContent.includes("decisions/fixture.md")'), 'memory source')
  assert.equal(await evaluate('document.querySelector("input[name=updates]").checked'), false)
  const choose = async agent => {
    await setValue('[data-testid=switch-harness]', agent)
    await waitFor(() => evaluate('document.querySelector("[data-testid=switch-harness]")?.value === "' + agent + '"'), 'switch ' + agent)
  }
  await setValue('#gateway-prompt', 'second-task')
  await ui?.capture('chat')
  await choose('claude')
  assert.equal(await evaluate('document.querySelector("#gateway-prompt").value'), 'second-task')
  assert.equal(await evaluate('window.completed.length'), 1)
  await clickText('发送')
  await waitFor(() => evaluate('window.completed.length === 2'), 'claude completed')
  await choose('codex')
  assert.equal(await evaluate('window.created.length'), 1)
  assert.equal(await evaluate('new Set(window.completed).size'), 1)
  await setValue('#gateway-prompt', 'draft-in-first')
  await clickText('打开边栏')
  await ui?.capture('drawer')
  await clickText('新建 Code 会话')
  await setValue('#gateway-cwd', fixture)
  await clickText('加载')
  await waitFor(() => evaluate('window.created.length === 2'), 'another session')
  await setValue('#gateway-prompt', 'draft-in-second')
  await clickSelector('.activity > button')
  await ui?.capture('activity')
  await clickSelector('.activity article button')
  await waitFor(() => evaluate('document.activeElement.id === "gateway-prompt" && document.activeElement.value === "draft-in-first"'), 'reply to original session')
  assert.equal(await evaluate('window.completed.length'), 2)
  const expected = route === 'lan' ? 'lan' : route === 'wan' ? 'p2p' : 'relay'
  await waitFor(() => evaluate('document.querySelector("[data-testid=gateway-route]")?.dataset.route === "' + expected + '"'), 'transport')
  console.log('PASS', expected, 'Codex → Claude → Codex, same session, draft, project memory, completion reply')
  ui?.verify()
}
