import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

export async function activityTurn({ fixture, say, tool }) {
  say('我先对照手机上的预览效果。')
  await tool('commandExecution', 'pnpm test', () => '42 tests passed')
  const results = []
  for (let i = 0; i < 5; i++) {
    const data = (await readFile(join(fixture, 'preview' + i + '.png'))).toString('base64')
    results.push({ type: 'image', mimeType: 'image/png', data })
  }
  await tool('view_image', '{}', () => results.slice(0, 2))
  await tool('view_image', '{}', () => results.slice(2))
  say('调整了按钮的颜色和间距。')
  await tool('fileChange', JSON.stringify([{ path: join(fixture, 'src/ui.css'), kind: { type: 'update' },
    diff: '@@ -1,2 +1,3 @@\n .send {\n-  color: white;\n+  color: var(--label);\n+  gap: 10px;' }]), () => 'completed')
  await tool('Write', JSON.stringify({ file_path: 'notes.txt' }), () => 'ok')
  say('最终效果如下。\n\n![修改后](preview0.png)')
}

export async function checkActivity({ offer, fixture, setValue, clickText, clickSelector, waitFor, evaluate, send }) {
  const theme = process.env.SINGULA_TEST_THEME === 'dark' ? 'dark' : 'light'
  const dir = new URL('../build/contrast/tools-' + theme + '/', import.meta.url)
  await mkdir(dir, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: fixture, windowsHide: true })
  await writeFile(join(fixture, 'notes.txt'), 'real working tree\n')
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 329, height: 679, deviceScaleFactor: 1.5, mobile: true })
  const capture = async name => {
    await wait(200)
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(new URL(name + '.png', dir), Buffer.from(data, 'base64'))
  }
  for (let i = 0; i < 5; i++) {
    const png = await evaluate(`(() => {
      const c = document.createElement('canvas')
      c.width = 360; c.height = 540
      const ctx = c.getContext('2d')
      ctx.fillStyle = 'hsl(' + ${i} * 59 + ',56%,92%)'
      ctx.fillRect(0,0,360,540)
      ctx.fillStyle = '#263248'
      ctx.font = 'bold 30px sans-serif'
      ctx.fillText('Singula Code', 28, 54)
      ctx.fillStyle = 'hsl(' + ${i} * 59 + ',52%,41%)'
      ctx.fillRect(20,80,320,230)
      ctx.fillRect(20,380,130,45)
      ctx.fillStyle = 'white'
      ctx.font = 'bold 102px sans-serif'
      ctx.fillText('0' + ${i + 1}, 106,230)
      return c.toDataURL().split(',')[1]
    })()`)
    await writeFile(join(fixture, 'preview' + i + '.png'), Buffer.from(png, 'base64'))
  }
  await setValue('#code-relay-offer', offer)
  await clickText('连接')
  await setValue('#gateway-agent', 'codex')
  await setValue('#gateway-cwd', fixture)
  await clickText('加载')
  await evaluate(`(() => {
    window.stats = { refs: 0, inline: 0, reads: 0, blocks: 0 }
    window.addEventListener('android-gateway-event', ({ detail }) => {
      const msg = JSON.parse(detail)
      if (msg.type === 'workspace/read/result') window.stats.reads++
      if (msg.type === 'workspace/download/result') window.stats.blocks++
      for (const item of msg.event?.content || []) {
        if (item.type === 'image_ref') window.stats.refs++
        if (item.type === 'image' && item.data) window.stats.inline++
      }
    })
  })()`)
  await setValue('#gateway-prompt', '改一下按钮样式，再给我看看效果')
  await clickText('发送')
  await waitFor(() => evaluate('window.completed.length > 0'), 'turn')
  await wait(400)
  const read = () => evaluate('document.querySelector("[role=log]").innerText')
  const scroll = (sel, block = 'center') => evaluate('document.querySelector(' + JSON.stringify(sel) + ').scrollIntoView({block:"' + block + '"})')
  const body = await read()
  assert.ok(body.includes('5 张图片') && body.includes('src/ui.css') && body.includes('+2') && body.includes('−1'))
  await scroll('[data-tool-toggle]', 'start')
  await capture('tools')
  await clickSelector('[data-tool-toggle]')
  assert.match(await read(), /42 tests passed/)
  await clickSelector('[data-tool-toggle]')
  await scroll('[data-picture-name]')
  await wait(250)
  assert.deepEqual(await evaluate('window.stats'), { refs: 5, inline: 0, reads: 0, blocks: 0 })
  assert.equal(await evaluate('document.querySelectorAll("[role=log] img").length'), 0)
  const loaded = () => waitFor(() => evaluate('document.querySelector("[data-tool-full] img")?.naturalWidth === 360'), 'loaded picture')
  await clickSelector('[data-gallery] [data-thumbnail] button')
  await loaded()
  const downloaded = await evaluate('window.stats.blocks')
  assert.ok(downloaded > 0)
  await capture('photo')
  await clickText('放大图片')
  await clickText('退出全屏')
  await clickSelector('[data-gallery] [data-thumbnail] button')
  await loaded()
  assert.equal(await evaluate('window.stats.blocks'), downloaded)
  await clickText('退出全屏')
  await clickSelector('[data-patch] button')
  await scroll('[data-tool-diff]')
  await capture('patch')
  assert.match(await read(), /color: var/)
  await clickText('全屏预览')
  await capture('full')
  await clickText('退出全屏')
  await clickSelector('[role=log] > div:has([data-patch]) + div [data-patch] button')
  await waitFor(async () => (await read()).includes('real working tree'), 'working tree patch')
  await scroll('[data-picture-name]')
  await clickSelector('[data-thumbnail]:has([data-picture-name]) button')
  await loaded()
  assert.equal(await evaluate('window.stats.reads'), 1)
  await clickText('退出全屏')
  await capture('answer')
  assert.equal(await evaluate('JSON.stringify(localStorage).includes("42 tests passed") || JSON.stringify(localStorage).includes("data:image/png;base64")'), false)
  assert.ok(body.indexOf('我先') < body.indexOf('5 张图片') && body.indexOf('5 张图片') < body.indexOf('调整了') &&
    body.indexOf('src/ui.css') < body.indexOf('最终效果'))
  const event = async data => {
    await evaluate(`window.dispatchEvent(new CustomEvent('android-gateway-event', { detail: JSON.stringify({
      type: 'session/event', sessionId: window.created[0], event: ${JSON.stringify(data)} }) }))`)
    await wait(60)
  }
  const last = '[role=log] > div:last-child '
  await event({ kind: 'tool_call_started', callId: 'terminal', tool: 'Bash' })
  await event({ kind: 'tool_call_input_delta', callId: 'terminal', delta: 'partial' })
  await event({ kind: 'tool_call_input', callId: 'terminal', input: '{"command":"pnpm lint"}' })
  await event({ kind: 'tool_call_progress', callId: 'terminal', output: 'checking', outputDelta: ' source' })
  await clickSelector(last + '[data-tool-toggle]')
  assert.match(await read(), /checking source/)
  assert.doesNotMatch(await read(), /partial/)
  await event({ kind: 'tool_call_ended', callId: 'terminal', exitCode: 2, content: [{ type: 'text', text: 'lint error' }] })
  assert.match(await read(), /退出码 2/)
  assert.match(await read(), /lint error/)
  await event({ kind: 'tool_call_started', callId: 'edit', tool: 'Edit' })
  await event({ kind: 'tool_call_input', callId: 'edit', input: JSON.stringify({ file_path: 'file.ts', old_string: 'a', new_string: 'b' }) })
  await event({ kind: 'tool_call_ended', callId: 'edit', result: 'ok', fileChanges: [{ path: 'file.ts', kind: 'modified' }, { path: '../private.png', kind: 'added' }] })
  assert.match(await read(), /file.ts/)
  assert.doesNotMatch(await read(), /private.png/)
  await event({ kind: 'tool_call_started', callId: 'patch', tool: 'apply_patch',
    input: '*** Begin Patch\n*** Update File: src/main.ts\n@@\n-old\n+new\n*** End Patch' })
  await event({ kind: 'tool_call_ended', callId: 'patch', result: 'ok' })
  assert.match(await read(), /src\/main.ts/)
  await event({ kind: 'tool_call_started', callId: 'missing', tool: 'view_image', input: 'missing.png' })
  await event({ kind: 'tool_call_ended', callId: 'missing', result: 'ok' })
  await scroll(last + '[data-thumbnail]')
  await clickSelector(last + '[data-thumbnail] button')
  await waitFor(() => evaluate("document.body.innerText.includes('图片加载失败')"), 'missing picture fallback')
  await clickText('退出全屏')
  assert.ok(await evaluate('!!document.querySelector("#gateway-prompt") && !document.querySelector("[role=alert]")'))
  console.log('PASS OAR tool events, transcript order, gallery, zoom, native edits, Git fallback, inline file image, storage')
}
