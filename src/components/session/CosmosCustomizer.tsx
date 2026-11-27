import clsx from 'clsx'
import { BlackHole } from '../../app/Cosmos.js'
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
import styles from './CosmosCustomizer.module.css'

const presetLabels: Record<CosmosPreset['id'], TranslationKey> = {
  accretion: 'cosmosPresetAccretion',
  nebula: 'cosmosPresetNebula',
  pulsar: 'cosmosPresetPulsar',
  supernova: 'cosmosPresetSupernova',
  aurora: 'cosmosPresetAurora',
  dwarf: 'cosmosPresetDwarf',
}

export const CosmosCustomizer = () => {
  const t = useTranslate()
  const appearance = useCosmosAppearance()

  return (
    <div className={styles.stack}>
      <section className={styles.previewCard} aria-label={t('uiSettings')}>
        <div className={styles.previewStage}>
          <BlackHole variant="preview" className={styles.previewHole} />
        </div>
        <p className={styles.hint}>{t('cosmosInteractHint')}</p>
      </section>

      <section className={styles.card}>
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
      </section>

      <section className={styles.card}>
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
      </section>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <span className={styles.sectionLabel}>{t('cosmosDiyPhysics')}</span>
          <Button variant="outlined" size="s" onClick={resetCosmosAppearance}>
            {t('cosmosReset')}
          </Button>
        </div>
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
      </section>
    </div>
  )
}
