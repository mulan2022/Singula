import { create } from 'zustand'

export type CosmosPresetId = 'accretion' | 'nebula' | 'pulsar' | 'supernova' | 'aurora' | 'dwarf' | 'custom'

export type CosmosAppearance = {
  preset: CosmosPresetId
  primary: string
  highlight: string
  accent: string
  spinSpeed: number
  tilt: number
  glow: number
  scale: number
}

export type CosmosPreset = Omit<CosmosAppearance, 'spinSpeed' | 'tilt' | 'glow' | 'scale'> & {
  id: Exclude<CosmosPresetId, 'custom'>
}

export const COSMOS_PRESETS: CosmosPreset[] = [
  { id: 'accretion', preset: 'accretion', primary: '#ff7b42', highlight: '#ffc46b', accent: '#8db4ff' },
  { id: 'nebula', preset: 'nebula', primary: '#a855f7', highlight: '#f0abfc', accent: '#60a5fa' },
  { id: 'pulsar', preset: 'pulsar', primary: '#06b6d4', highlight: '#67e8f9', accent: '#818cf8' },
  { id: 'supernova', preset: 'supernova', primary: '#f43f5e', highlight: '#fda4af', accent: '#fbbf24' },
  { id: 'aurora', preset: 'aurora', primary: '#10b981', highlight: '#6ee7b7', accent: '#38bdf8' },
  { id: 'dwarf', preset: 'dwarf', primary: '#94a3b8', highlight: '#e2e8f0', accent: '#60a5fa' },
]

export const DEFAULT_COSMOS_APPEARANCE: CosmosAppearance = {
  preset: 'accretion',
  primary: '#ff7b42',
  highlight: '#ffc46b',
  accent: '#8db4ff',
  spinSpeed: 1,
  tilt: 76,
  glow: 1,
  scale: 1,
}

const STORAGE_KEY = 'chat-demo:cosmos-appearance'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const isHex = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value)

const hexToRgb = (hex: string): [number, number, number] => {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

const mixRgb = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
]

const rgbCss = ([r, g, b]: [number, number, number]) => `${r}, ${g}, ${b}`
const rgbSolid = ([r, g, b]: [number, number, number]) => `rgb(${r}, ${g}, ${b})`

const loadAppearance = (): CosmosAppearance => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return DEFAULT_COSMOS_APPEARANCE
    }
    const parsed = JSON.parse(raw) as Partial<CosmosAppearance>
    const preset: CosmosPresetId =
      parsed.preset && ['accretion', 'nebula', 'pulsar', 'supernova', 'aurora', 'dwarf', 'custom'].includes(parsed.preset)
        ? parsed.preset
        : 'accretion'
    return {
      preset,
      primary: isHex(parsed.primary) ? parsed.primary : DEFAULT_COSMOS_APPEARANCE.primary,
      highlight: isHex(parsed.highlight) ? parsed.highlight : DEFAULT_COSMOS_APPEARANCE.highlight,
      accent: isHex(parsed.accent) ? parsed.accent : DEFAULT_COSMOS_APPEARANCE.accent,
      spinSpeed: typeof parsed.spinSpeed === 'number' && Number.isFinite(parsed.spinSpeed)
        ? clamp(parsed.spinSpeed, 0.3, 3) : 1,
      tilt: typeof parsed.tilt === 'number' && Number.isFinite(parsed.tilt)
        ? clamp(parsed.tilt, 52, 84) : 76,
      glow: typeof parsed.glow === 'number' && Number.isFinite(parsed.glow)
        ? clamp(parsed.glow, 0.4, 1.6) : 1,
      scale: typeof parsed.scale === 'number' && Number.isFinite(parsed.scale)
        ? clamp(parsed.scale, 0.75, 1.25) : 1,
    }
  } catch {
    return DEFAULT_COSMOS_APPEARANCE
  }
}

export const useCosmosAppearance = create<CosmosAppearance>(loadAppearance)

const BRAND_VARS = [
  '--accretion',
  '--accretion-glow',
  '--dsw-alias-brand-primary',
  '--dsw-alias-brand-primary-invert',
  '--dsw-alias-brand-text',
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-button-primary-hover',
  '--dsw-alias-button-ghost-active-border',
  '--dsw-alias-button-ghost-active-fill',
  '--dsw-alias-button-ghost-active-hover',
  '--dsw-specific-bubble',
  '--dsw-specific-sidebar-nav-item-active-accent',
  '--cosmos-haze-warm',
  '--cosmos-haze-cool',
] as const

export const applyCosmosAppearance = (appearance = useCosmosAppearance.getState()) => {
  const body = document.body
  if (!body) {
    return
  }
  const dark = body.hasAttribute('data-ds-dark-theme')
  const pRgb = hexToRgb(appearance.primary)
  const hRgb = hexToRgb(appearance.highlight)
  const aRgb = hexToRgb(appearance.accent)

  body.style.setProperty('--bh-primary', appearance.primary)
  body.style.setProperty('--bh-highlight', appearance.highlight)
  body.style.setProperty('--bh-accent', appearance.accent)
  body.style.setProperty('--bh-primary-rgb', rgbCss(pRgb))
  body.style.setProperty('--bh-highlight-rgb', rgbCss(hRgb))
  body.style.setProperty('--bh-accent-rgb', rgbCss(aRgb))
  body.style.setProperty('--bh-tilt', `${appearance.tilt}deg`)
  body.style.setProperty('--bh-tilt-scale', Math.max(0.12, Math.cos((appearance.tilt * Math.PI) / 180)).toFixed(3))
  body.style.setProperty('--bh-spin-base', `${(16 / appearance.spinSpeed).toFixed(2)}s`)
  body.style.setProperty('--bh-spin-fast', `${(6.5 / appearance.spinSpeed).toFixed(2)}s`)
  body.style.setProperty('--bh-glow', String(appearance.glow))
  body.style.setProperty('--bh-glow-opacity', String(clamp(appearance.glow * 0.72, 0.25, 1)))
  body.style.setProperty('--bh-scale', String(appearance.scale))

  const isDefaultColors =
    appearance.primary.toLowerCase() === DEFAULT_COSMOS_APPEARANCE.primary &&
    appearance.highlight.toLowerCase() === DEFAULT_COSMOS_APPEARANCE.highlight &&
    appearance.accent.toLowerCase() === DEFAULT_COSMOS_APPEARANCE.accent

  if (isDefaultColors) {
    for (const name of BRAND_VARS) {
      body.style.removeProperty(name)
    }
    return
  }

  const brandLight = mixRgb(pRgb, [20, 14, 24], 0.14)
  const brandDark = mixRgb(pRgb, [255, 255, 255], 0.16)
  const buttonFill = mixRgb(pRgb, hRgb, 0.25)
  const buttonHover = mixRgb(pRgb, hRgb, 0.42)
  const textLight = mixRgb(pRgb, [18, 12, 20], 0.28)
  const invertLight = mixRgb(pRgb, [15, 10, 18], 0.38)
  const invertDark = mixRgb(hRgb, [255, 255, 255], 0.48)

  body.style.setProperty(
    '--accretion',
    `linear-gradient(120deg, ${appearance.primary} 0%, ${rgbSolid(buttonFill)} 48%, ${appearance.highlight} 100%)`,
  )
  body.style.setProperty(
    '--accretion-glow',
    dark
      ? `0 0 0 1px rgba(${rgbCss(hRgb)}, 0.42), 0 0 22px rgba(${rgbCss(pRgb)}, 0.24)`
      : `0 0 0 1px rgba(${rgbCss(brandLight)}, 0.4), 0 0 18px rgba(${rgbCss(pRgb)}, 0.18)`,
  )
  body.style.setProperty('--dsw-alias-brand-primary', rgbSolid(dark ? brandDark : brandLight))
  body.style.setProperty('--dsw-alias-brand-primary-invert', rgbSolid(dark ? invertDark : invertLight))
  body.style.setProperty('--dsw-alias-brand-text', dark ? appearance.highlight : rgbSolid(textLight))
  body.style.setProperty('--dsw-alias-button-primary-fill', rgbSolid(buttonFill))
  body.style.setProperty('--dsw-alias-button-primary-hover', rgbSolid(buttonHover))
  body.style.setProperty('--dsw-alias-button-ghost-active-border', `rgba(${rgbCss(pRgb)}, ${dark ? 0.48 : 0.4})`)
  body.style.setProperty('--dsw-alias-button-ghost-active-fill', `rgba(${rgbCss(pRgb)}, ${dark ? 0.16 : 0.12})`)
  body.style.setProperty('--dsw-alias-button-ghost-active-hover', `rgba(${rgbCss(pRgb)}, ${dark ? 0.24 : 0.2})`)
  body.style.setProperty('--dsw-specific-bubble', `rgba(${rgbCss(pRgb)}, ${dark ? 0.14 : 0.12})`)
  body.style.setProperty('--dsw-specific-sidebar-nav-item-active-accent', `rgba(${rgbCss(pRgb)}, ${dark ? 0.16 : 0.15})`)
  body.style.setProperty('--cosmos-haze-warm', `rgba(${rgbCss(pRgb)}, ${dark ? 0.2 : 0.3})`)
  body.style.setProperty('--cosmos-haze-cool', `rgba(${rgbCss(aRgb)}, ${dark ? 0.14 : 0.24})`)
}

const saveAppearance = (next: CosmosAppearance) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 隐私模式或存储不可用时忽略。
  }
}

export const updateCosmosAppearance = (patch: Partial<CosmosAppearance>) => {
  const next: CosmosAppearance = { ...useCosmosAppearance.getState(), ...patch }
  useCosmosAppearance.setState(next)
  saveAppearance(next)
  applyCosmosAppearance(next)
}

export const selectCosmosPreset = (preset: CosmosPreset) => {
  updateCosmosAppearance({
    preset: preset.id,
    primary: preset.primary,
    highlight: preset.highlight,
    accent: preset.accent,
  })
}

export const resetCosmosAppearance = () => {
  useCosmosAppearance.setState(DEFAULT_COSMOS_APPEARANCE)
  saveAppearance(DEFAULT_COSMOS_APPEARANCE)
  applyCosmosAppearance(DEFAULT_COSMOS_APPEARANCE)
}
