import clsx from 'clsx'
import { useState } from 'react'
import {
  COSMOS_PRESETS,
  resetCosmosAppearance,
  selectCosmosPreset,
  updateCosmosAppearance,
  useCosmosAppearance,
  type CosmosPreset,
} from '../../app/cosmosAppearance.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './CosmosCustomizer.module.css'

const presetLabels: Record<CosmosPreset['id'], TranslationKey> = {
  accretion: 'cosmosPresetAccretion',
  nebula: 'cosmosPresetNebula',
  pulsar: 'cosmosPresetPulsar',
  supernova: 'cosmosPresetSupernova',
  aurora: 'cosmosPresetAurora',
  dwarf: 'cosmosPresetDwarf',
}

const IconSparkles15 = () => (
  <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 1.6 9.5 6.5 14.4 8 9.5 9.5 8 14.4 6.5 9.5 1.6 8 6.5 6.5 8 1.6Z"
      stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" />
  </svg>
)

export const CosmosCustomizer = () => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const appearance = useCosmosAppearance()

  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={clsx(styles.trigger, open && styles.triggerOpen)}
        aria-expanded={open}
        aria-label={t('cosmosDiyTitle')}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className={styles.triggerSwatch}
          style={{ background: `linear-gradient(135deg, ${appearance.primary}, ${appearance.highlight})` }}
          aria-hidden="true"
        />
        <IconSparkles15 />
        <span>{t('cosmosDiyButton')}</span>
      </button>

      {open ? (
        <section className={styles.panel} aria-label={t('cosmosDiyTitle')}>
          <div className={styles.panelHeader}>
            <strong>{t('cosmosDiyTitle')}</strong>
            <button
              type="button"
              className={styles.closeBtn}
              aria-label={t('close')}
              onClick={() => setOpen(false)}
            >
              <IconCloseOutline16 />
            </button>
          </div>
          <p className={styles.hint}>{t('cosmosInteractHint')}</p>

          <div className={styles.section}>
            <span className={styles.sectionLabel}>{t('cosmosDiyPresets')}</span>
            <div className={styles.presetGrid}>
              {COSMOS_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={clsx(styles.presetBtn, appearance.preset === preset.id && styles.presetBtnActive)}
                  onClick={() => selectCosmosPreset(preset)}
                >
                  <span
                    className={styles.presetDot}
                    style={{ background: `linear-gradient(135deg, ${preset.primary}, ${preset.highlight})` }}
                    aria-hidden="true"
                  />
                  <span>{t(presetLabels[preset.id])}</span>
                </button>
              ))}
            </div>
          </div>

          <div className={styles.section}>
            <span className={styles.sectionLabel}>{t('cosmosDiyColors')}</span>
            <div className={styles.colorRow}>
              <label className={styles.colorField}>
                <input
                  type="color"
                  value={appearance.primary}
                  onChange={(event) => updateCosmosAppearance({ preset: 'custom', primary: event.target.value })}
                />
                <span>{t('cosmosColorPrimary')}</span>
              </label>
              <label className={styles.colorField}>
                <input
                  type="color"
                  value={appearance.highlight}
                  onChange={(event) => updateCosmosAppearance({ preset: 'custom', highlight: event.target.value })}
                />
                <span>{t('cosmosColorHighlight')}</span>
              </label>
              <label className={styles.colorField}>
                <input
                  type="color"
                  value={appearance.accent}
                  onChange={(event) => updateCosmosAppearance({ preset: 'custom', accent: event.target.value })}
                />
                <span>{t('cosmosColorAccent')}</span>
              </label>
            </div>
          </div>

          <div className={styles.section}>
            <span className={styles.sectionLabel}>{t('cosmosDiyPhysics')}</span>
            <div className={styles.sliders}>
              <label className={styles.sliderField}>
                <div className={styles.sliderHead}>
                  <span>{t('cosmosSpinSpeed')}</span>
                  <code>{appearance.spinSpeed.toFixed(1)}×</code>
                </div>
                <input
                  type="range"
                  min={0.3}
                  max={3}
                  step={0.1}
                  value={appearance.spinSpeed}
                  onChange={(event) => updateCosmosAppearance({ spinSpeed: Number(event.target.value) })}
                />
              </label>
              <label className={styles.sliderField}>
                <div className={styles.sliderHead}>
                  <span>{t('cosmosTilt')}</span>
                  <code>{Math.round(appearance.tilt)}°</code>
                </div>
                <input
                  type="range"
                  min={52}
                  max={84}
                  step={1}
                  value={appearance.tilt}
                  onChange={(event) => updateCosmosAppearance({ tilt: Number(event.target.value) })}
                />
              </label>
              <label className={styles.sliderField}>
                <div className={styles.sliderHead}>
                  <span>{t('cosmosGlow')}</span>
                  <code>{Math.round(appearance.glow * 100)}%</code>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={1.6}
                  step={0.05}
                  value={appearance.glow}
                  onChange={(event) => updateCosmosAppearance({ glow: Number(event.target.value) })}
                />
              </label>
              <label className={styles.sliderField}>
                <div className={styles.sliderHead}>
                  <span>{t('cosmosScale')}</span>
                  <code>{Math.round(appearance.scale * 100)}%</code>
                </div>
                <input
                  type="range"
                  min={0.75}
                  max={1.25}
                  step={0.05}
                  value={appearance.scale}
                  onChange={(event) => updateCosmosAppearance({ scale: Number(event.target.value) })}
                />
              </label>
            </div>
          </div>

          <div className={styles.panelFooter}>
            <Button variant="outlined" size="s" onClick={resetCosmosAppearance}>
              {t('cosmosReset')}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
