import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

// Run via gateway-apk-download-browser.mjs with SINGULA_TEST_SWITCH=1.
export async function checkSwitching({ evaluate, setValue, clickText, clickSelector, waitFor, fixture, codexInputs }) {
  const other = join(fixture, 'second')
  await mkdir(other)
  const attach = (name, content) => evaluate('(' + ((name, content) => {
    const dt = new DataTransfer()
    dt.items.add(new File([content], name, { type: 'image/png' }))
    const input = document.querySelector('[data-testid=gateway-attach-input]')
    input.files = dt.files
    input.dispatchEvent(new Event('change', {bubbles:true}))
  }).toString() + ')(...' + JSON.stringify([name, content]) + ')')
  const draft = () => evaluate('document.querySelector("#gateway-prompt")?.value')
  const chips = () => evaluate('document.querySelector("[data-testid=gateway-pending-files]")?.innerText || ""')
  const create = async (agent, cwd) => {
    await clickText('打开边栏')
    await clickText('新建 Code 会话')
    await setValue('#gateway-agent', agent)
    await setValue('#gateway-cwd', cwd)
    await clickText('加载')
    await clickSelector('#gateway-prompt')
  }
  const open = async index => {
    await clickText('打开边栏')
    const id = await evaluate('window.created[' + index + ']')
    await clickSelector('[data-live-session="' + id + '"]')
    await waitFor(() => evaluate('!!document.querySelector("#gateway-prompt")'), 'active session')
  }
  const submit = () => clickText('发送')
  const hold = type => evaluate('window.hold = ' + JSON.stringify(type))
  const held = () => waitFor(() => evaluate('window.held.length'), 'withheld response')
  const release = () => evaluate('window.releaseHeld()')
  const legacy = process.env.SINGULA_TEST_LEGACY === '1'
  const useWholeFiles = () => evaluate(`window.dispatchEvent(new CustomEvent('android-gateway-event', {detail: JSON.stringify({
    type:'gateway/config/result', protocol:1, sessionIdleMs:60000
  })}))`)
  if (legacy) {
    await evaluate('window.emulateLegacy = true')
    await useWholeFiles()
  }
  const responseType = legacy ? 'workspace/write/result' : 'workspace/upload/result'
  const a = await evaluate('window.created[0]')
  await evaluate('window.oldPicker = document.querySelector("[data-testid=gateway-attach-input]"); true')
  await setValue('#gateway-prompt', 'A-only')
  await attach('photo.png', 'bytes-for-a')
  await hold(responseType)
  await submit()
  await held()
  await create('claude', other)
  const b = await evaluate('window.created[1]')
  assert.notEqual(a, b)
  assert.equal(await draft(), '', 'A draft leaked into B')
  assert.equal(await chips(), '', 'A attachment leaked into B')
  assert.equal(await evaluate('document.querySelector("#gateway-prompt").disabled'), false)
  await evaluate(`(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['late picker'], 'picker-a.png'))
    window.oldPicker.files = dt.files
    window.oldPicker.dispatchEvent(new Event('change', {bubbles:true}))
    window.oldPicker = null
  })()`)
  assert.equal(await chips(), '', 'delayed A picker selection leaked into B')
  await setValue('#gateway-prompt', 'B-only')
  await attach('photo.png', 'bytes-for-b')
  await submit()
  await waitFor(() => evaluate('window.held.length === 2'), 'second simultaneous upload')
  await evaluate('window.held.reverse()')
  await release()
  await waitFor(() => evaluate('window.completed.length === 2'), 'two independent responses')
  assert.deepEqual((await evaluate('window.completed')).sort(), [a,b].sort())
  assert.equal(codexInputs.length, 1)
  assert.match(codexInputs[0], /A-only/)
  assert.doesNotMatch(codexInputs[0], /B-only/)
  assert.equal(await readFile(join(fixture, 'photo.png'), 'utf8'), 'bytes-for-a')
  assert.equal(await readFile(join(other, 'photo.png'), 'utf8'), 'bytes-for-b')
  assert.match(await evaluate('document.body.innerText'), /B-only/)
  assert.doesNotMatch(await evaluate('document.body.innerText'), /A-only/)
  console.log('PASS simultaneous same-name uploads, reversed acknowledgements, isolated harnesses and paths')

  await setValue('#gateway-prompt', 'B-draft')
  await attach('b-only.png', 'draft-b')
  await open(0)
  assert.equal(await draft(), '')
  assert.equal(await chips(), '')
  await setValue('#gateway-prompt', 'A-draft')
  await attach('a-only.png', 'draft-a')
  await create('codex', fixture)
  assert.equal(await draft(), '')
  assert.equal(await chips(), '')
  await open(1)
  assert.equal(await draft(), 'B-draft')
  assert.match(await chips(), /b-only.png/)
  await open(0)
  assert.equal(await draft(), 'A-draft')
  assert.match(await chips(), /a-only.png/)
  assert.doesNotMatch(await chips(), /b-only.png/)
  assert(!(await readdir(fixture)).includes('a-only.png'))
  console.log('PASS separate unsent drafts across same-harness, same-directory and cross-harness switches')

  // Cancel once the server has written a file but before the mobile app sees its acknowledgement.
  await hold(responseType)
  await submit()
  await held()
  await open(1)
  assert.equal(await draft(), 'B-draft')
  await open(0)
  await clickSelector('[data-testid=gateway-cancel-upload]')
  await waitFor(() => evaluate('!document.querySelector("#gateway-prompt").disabled'), 'cancel upload')
  await release()
  assert.equal(await draft(), 'A-draft')
  assert.match(await chips(), /a-only.png/)
  assert.equal(codexInputs.length, 1)
  await submit()
  await waitFor(() => evaluate('window.completed.length === 3'), 'retry on original session')
  assert.equal(codexInputs.length, 2)
  assert.match(codexInputs[1], /A-draft/)
  assert.equal(await evaluate('window.completed.at(-1)'), a)
  console.log('PASS cancel keeps draft, ignores late ack, retries only after explicit send')

  // Withhold a prompt altogether, then let the second conversation synchronize first.
  if (!legacy && process.env.SINGULA_TEST_ROUTE === 'relay') {
    await setValue('#gateway-prompt', 'A-unconfirmed')
    await evaluate('window.droppedOutgoing = 0; window.dropOutgoing = true')
    await submit()
    await waitFor(() => evaluate('window.droppedOutgoing > 0'), 'drop A prompt')
    await evaluate('window.dropOutgoing = false')
    await open(1)
    assert.equal(await draft(), 'B-draft')
    assert.match(await chips(), /b-only.png/)
    await open(0)
    await waitFor(async () => (await draft()) === 'A-unconfirmed', 'restore A without resending it')
    assert.match(await evaluate('document.body.innerText'), /未确认送达/)
    assert.equal(codexInputs.length, 2)
    await setValue('#gateway-prompt', '')
    console.log('PASS unconfirmed A restored only on A after B sync, with no automatic replay')
  }

  // A lost or very late session creation response must not take focus away from an explicit switch.
  await hold('session/created')
  await clickText('打开边栏')
  await clickText('新建 Code 会话')
  await setValue('#gateway-agent', 'kimi')
  await setValue('#gateway-cwd', other)
  await clickText('加载')
  await held()
  await open(1)
  await release()
  await waitFor(() => evaluate('window.created.length === 4'), 'delayed creation')
  assert.equal(await draft(), 'B-draft')
  assert.match(await chips(), /b-only.png/)
  assert.match(await evaluate('document.body.innerText'), /Claude Code/)
  console.log('PASS stale creation cannot steal focus or overwrite Claude state')

  // Force the old whole-file path. An acknowledgement for the right name on the
  // wrong session cannot authorize a send, and closing the owner invalidates it.
  await useWholeFiles()
  await hold('workspace/write/result')
  await submit()
  await held()
  await evaluate(`(() => {
    const ack = JSON.parse(window.held[0])
    window.hold = null
    window.dispatchEvent(new CustomEvent('android-gateway-event', {detail: JSON.stringify({
      ...ack, sessionId:window.created[0]
    })}))
  })()`)
  await open(0)
  await clickText('打开边栏')
  const bSelector = '[data-live-session="' + b + '"]'
  assert.equal(await evaluate('document.querySelector(' + JSON.stringify(bSelector) + ').dataset.composerState'), 'uploading')
  await clickSelector(bSelector + ' ~ button[aria-label="关闭"]')
  await waitFor(() => evaluate('!document.querySelector(' + JSON.stringify(bSelector) + ')'), 'closed session')
  await release()
  await clickSelector('[data-live-session="' + a + '"]')
  assert.equal(await draft(), '')
  assert.equal(await chips(), '')
  assert.equal(await evaluate('window.completed.length'), 3)
  assert.equal(codexInputs.length, 2)
  console.log('PASS legacy wrong-session ack and disposal never dispatch another prompt')
}
