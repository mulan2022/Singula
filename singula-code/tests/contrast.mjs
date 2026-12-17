import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'

// Executed inside a paired browser fixture, never on a user's WebView.
function measure() {
  const read = value => value.match(/[\d.]+/g).map(Number)
  const mix = (top, bottom, opacity = 1) => {
    const alpha = (top[3] ?? 1) * opacity
    return bottom.map((v, i) => v + (top[i] - v) * alpha)
  }
  const lum = rgb => rgb.reduce((s, c, i) => {
    const v = c / 255
    return s + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
  }, 0)
  const rows = []
  const region = document.querySelector('.activity section, .code-side') ?? document.body
  for (const node of region.querySelectorAll('*')) {
    const box = node.getBoundingClientRect()
    if (!box.width || !box.height || box.bottom < 0 || box.top > innerHeight || node.closest('[disabled]')) continue
    const field = node.matches('textarea,input:not([type=checkbox]),select')
    if (!field && ![...node.childNodes].some(c => c.nodeType === 3 && c.textContent.trim())) continue
    const css = getComputedStyle(node, field && !node.value && node.placeholder ? '::placeholder' : null)
    if (css.visibility !== 'visible') continue
    let layers = [], opacity = 1
    for (let el = node; el; el = el.parentElement) {
      const style = getComputedStyle(el)
      opacity *= Number(style.opacity)
      layers.unshift(style)
    }
    let backgrounds = [[255, 255, 255]]
    for (const style of layers) {
      backgrounds = backgrounds.map(bg => mix(read(style.backgroundColor), bg))
      if (style.backgroundImage.startsWith('linear-gradient(')) {
        const stops = style.backgroundImage.match(/rgba?\([^)]+\)/g)
        if (stops) backgrounds = stops.map(stop => mix(read(stop), backgrounds[0]))
      }
    }
    const ratio = Math.min(...backgrounds.map(bg => {
      const a = lum(bg), b = lum(mix(read(css.color), bg, opacity))
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    }))
    rows.push({ el: node.id || node.classList[0] || node.tagName, ratio: Number(ratio.toFixed(2)), color: css.color,
      background: backgrounds[0].map(Math.round).join(',') })
  }
  return rows
}

export async function startCheck({ send, evaluate, waitFor }) {
  const theme = process.env.SINGULA_TEST_THEME
  assert.ok(['light', 'dark'].includes(theme))
  const dir = new URL('../build/contrast/' + theme + '/', import.meta.url)
  await mkdir(dir, { recursive: true })
  await send('Emulation.setDeviceMetricsOverride', { width: 329, height: 679, deviceScaleFactor: 1.5, mobile: true })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
  await waitFor(() => evaluate('document.body.classList.contains("' + theme + '")'), 'theme ' + theme)
  const problems = []
  return {
    async capture(stage) {
      await wait(260)
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      await writeFile(new URL(stage + '.png', dir), Buffer.from(data, 'base64'))
      const rows = await evaluate('(' + measure.toString() + ')()')
      assert.ok(rows.length, stage)
      const bad = rows.filter(row => row.ratio < 4.5)
      console.log(stage, rows.length, 'checked; minimum', Math.min(...rows.map(row => row.ratio)), JSON.stringify(bad.slice(0, 8)))
      problems.push(...bad)
    },
    verify() { assert.equal(problems.length, 0, 'Low contrast in ' + theme) },
  }
}
