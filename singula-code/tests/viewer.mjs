import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

export async function checkViewer({ offer, fixture, setValue, clickText, clickSelector, waitFor, evaluate, send }) {
  const theme = process.env.SINGULA_TEST_THEME === 'dark' ? 'dark' : 'light'
  const dir = new URL(theme === 'dark' ? '../build/contrast/viewer-dark/' : '../build/contrast/viewer/', import.meta.url)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
  await mkdir(dir, { recursive: true })
  const capture = async name => {
    await delay(150)
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(new URL(name + '.png', dir), Buffer.from(data, 'base64'))
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 329, height: 679, deviceScaleFactor: 1.5, mobile: true })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  const filename = 'a-very-long-filename-' + 'mobile-preview-'.repeat(4) + 'end.txt'
  execFileSync('git', ['init', '-q'], { cwd: fixture, windowsHide: true })
  await writeFile(join(fixture, '.git/info/exclude'), '*\n!' + filename + '\n!chart.png\n')
  await writeFile(join(fixture, filename), ('const message = "' + 'abcdef'.repeat(16) + '";\n').repeat(40))
  const png = await evaluate(`(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2048; canvas.height = 1536
    const ctx = canvas.getContext('2d')
    ctx.font = '48px sans-serif'
    for (let i = 0; i < 48; i++) {
      const x = (i % 8) * 256, y = Math.floor(i / 8) * 256
      ctx.fillStyle = 'hsl(' + i * 7 + ',55%,44%)'
      ctx.fillRect(x,y,256,256)
      ctx.fillStyle = 'white'; ctx.fillText(String(i),x+96,y+138)
    }
    return canvas.toDataURL().split(',')[1]
  })()`)
  await writeFile(join(fixture, 'chart.png'), Buffer.from(png, 'base64'))
  const touch = (type, ...points) => send('Input.dispatchTouchEvent', {
    type: 'touch' + type, touchPoints: points.map(([x,y], id) => ({ x, y, id }))
  })
  const el = sel => 'document.querySelector(' + JSON.stringify(sel) + ')'
  const ready = sel => waitFor(() => evaluate('!!' + el(sel)), sel)
  const swipe = async sel => {
    await ready(sel)
    const obj = el(sel)
    await evaluate(obj + '.scrollLeft = 0')
    await evaluate(obj + '.scrollIntoView({block:"center"})')
    await delay(250)
    const { x, y, width, height } = await evaluate(obj + '.getBoundingClientRect().toJSON()')
    const px = x + width * .85, py = y + Math.min(height / 2, 90)
    assert.ok(width < 330 && width > 80, sel + ' width ' + width)
    await touch('Start', [px, py])
    for (let i = 1; i <= 8; i++) await touch('Move', [px - width * i * .085, py])
    await touch('End')
    await delay(350)
    const offset = await evaluate(obj + '.scrollLeft')
    console.log('swipe', sel, width, offset)
    assert.ok(offset > 15)
  }
  const toggle = async (level, open) => {
    await clickSelector('[data-full-toggle=' + level + ']')
    await delay(90)
    const box = await evaluate(el('[data-workspace-full=' + level + ']') + '?.getBoundingClientRect().toJSON()')
    if (open) assert.deepEqual([box?.x, box?.y, box?.width, box?.height], [0,0,329,679])
    else assert.ok(!box)
  }
  await setValue('#code-relay-offer', offer)
  await clickText('连接')
  await setValue('#gateway-agent', 'codex')
  await setValue('#gateway-cwd', fixture)
  await clickText('加载')
  await ready('[data-testid=switch-harness]')
  assert.equal(await evaluate('getComputedStyle(' + el('[data-testid=switch-harness]') + ').backgroundColor'), 'rgba(0, 0, 0, 0)')
  assert.equal(await evaluate('document.body.innerText.includes("查看 git status")'), false)
  await capture('empty')
  await clickText('打开边栏')
  await clickText('项目文件')
  const entry = '[data-testid="workspace-entry-' + filename + '"]'
  await ready(entry)
  await capture('files')
  await swipe(entry + ' strong')
  await clickSelector(entry)
  const text = '[data-testid=workspace-preview] pre'
  await swipe(text)
  await toggle('panel', true)
  await toggle('preview', true)
  await swipe(text)
  await capture('text')
  await toggle('preview', false)
  await clickSelector('[data-testid="workspace-entry-chart.png"]')
  await clickSelector('[data-image-open]')
  await ready('[data-image-stage] img')
  await delay(220)
  await capture('fit')
  await touch('Start', [119,340], [209,340])
  for (let i = 1; i <= 9; i++) await touch('Move', [119-i*10,340], [209+i*10,340])
  await touch('End')
  await delay(100)
  const zoom = await evaluate(el('[data-image-controls] output') + '.innerText')
  console.log('pinch zoom', zoom)
  assert.ok(parseInt(zoom,10) > 220)
  const left = () => evaluate(el('[data-image-stage] img') + '.getBoundingClientRect().left')
  const before = await left()
  await touch('Start', [240,350])
  await touch('Move', [90,350])
  await touch('End')
  await delay(100)
  assert.ok(before - await left() > 80)
  await capture('zoom')
  await clickText('适应屏幕')
  await clickText('放大图片')
  await delay(80)
  assert.equal(await evaluate(el('[data-image-controls] output') + '.innerText'), '200%')
  await toggle('preview', false)
  await toggle('panel', false)
  await clickText('打开边栏')
  await clickText('改动')
  const git = '[data-testid=git-changes-panel]'
  await ready(git + ' button strong')
  await capture('changes')
  await swipe(git + ' button strong')
  await clickSelector(git + ' button strong')
  const diff = '[data-testid=git-diff-preview] > div:last-child'
  await swipe(diff)
  await toggle('panel', true)
  await toggle('preview', true)
  await swipe(diff)
  await capture('diff')
  await toggle('preview', false)
  await evaluate('[...document.querySelectorAll("[data-testid=git-changes-panel] button strong")].find(el=>el.innerText==="chart.png").click()')
  await clickSelector('[data-image-open]')
  await ready('[data-image-stage] img')
  await toggle('preview', false)
  await toggle('panel', false)
  console.log('PASS Code mobile files, changes, touch scrolling, full screen, pinch, pan, reset and zoom buttons')
}
