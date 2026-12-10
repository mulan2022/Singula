import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  imageProviders, qwenImageModels, validImageModel, validQwenWorkspaceId,
  type ImageProvider, type QwenImageRegion,
} from '../../services/api/imageGeneration.js'
import { listProviderModels } from '../../services/api/providerClient.js'
import {
  providerIds,
  providers,
  validProviderBase,
  type AnthropicAuth,
  type ProviderId,
} from '../../services/api/providers.js'
import {
  getProviderKey,
  setApiKey,
  setImageGeneration,
  setProviderProfile,
  setSamplingSettings,
  setSelectedModel,
  useSettings,
} from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import styles from './ModelSettings.module.css'

export const ModelSettings = () => {
  const t = useTranslate()
  const current = useSettings((state) => state.selectedModel)
  const folderId = useChatStore((state) => state.activeFolderId)
  const [provider, selectProvider] = useState(current.provider)
  return (
    <div className={styles.form}>
      <label>
        {t('modelProvider')}
        <select
          value={provider}
          onChange={(event) => selectProvider(event.target.value as ProviderId)}
        >
          {providerIds.map((id) => (
            <option key={id} value={id}>
              {id === 'custom-anthropic' ? t('modelCustomAnthropic') : providers[id].name}
            </option>
          ))}
        </select>
      </label>
      <ProviderSettings key={`${folderId}:${provider}`} provider={provider} />
      <p>{t('modelSharingNotice')}</p>
      <SamplingSettingsSection key={`sampling:${folderId}`} />
      <ImageModelSettings key={folderId} />
    </div>
  )
}

const SamplingSettingsSection = () => {
  const t = useTranslate()
  const sampling = useSettings((state) => state.sampling)
  const [tempText, setTempText] = useState(() => sampling.temperature === undefined ? '' : String(sampling.temperature))
  const [topPText, setTopPText] = useState(() => sampling.topP === undefined ? '' : String(sampling.topP))
  const [topKText, setTopKText] = useState(() => sampling.topK === undefined ? '' : String(sampling.topK))

  useEffect(() => {
    setTempText(sampling.temperature === undefined ? '' : String(sampling.temperature))
    setTopPText(sampling.topP === undefined ? '' : String(sampling.topP))
    setTopKText(sampling.topK === undefined ? '' : String(sampling.topK))
  }, [sampling.temperature, sampling.topP, sampling.topK])

  const hasCustom = sampling.temperature !== undefined || sampling.topP !== undefined || sampling.topK !== undefined

  const updateField = (key: 'temperature' | 'topP' | 'topK', raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) {
      setSamplingSettings({ ...sampling, [key]: undefined })
      return
    }
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) {
      setSamplingSettings({ ...sampling, [key]: parsed })
    }
  }

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <strong>{t('modelSamplingTitle')}</strong>
        <Button
          size="s"
          variant="outlined"
          disabled={!hasCustom}
          onClick={() => setSamplingSettings({})}
        >
          {t('modelSamplingReset')}
        </Button>
      </div>
      <div className={styles.presets}>
        <Button size="s" variant="outlined" onClick={() => setSamplingSettings({})}>
          {t('modelSamplingPresetDefault')}
        </Button>
        <Button size="s" variant="outlined" onClick={() => setSamplingSettings({ temperature: 0.3, topP: 0.9 })}>
          {t('modelSamplingPresetPrecise')}
        </Button>
        <Button size="s" variant="outlined" onClick={() => setSamplingSettings({ temperature: 1, topP: 0.95 })}>
          {t('modelSamplingPresetBalanced')}
        </Button>
        <Button size="s" variant="outlined" onClick={() => setSamplingSettings({ temperature: 1.3, topP: 0.95 })}>
          {t('modelSamplingPresetCreative')}
        </Button>
      </div>
      <div className={styles.paramRow}>
        <div className={styles.paramLabel}>
          <span>Temperature</span>
          <span className={styles.paramValue}>
            {sampling.temperature === undefined ? t('modelSamplingDefault') : sampling.temperature}
          </span>
        </div>
        <div className={styles.paramControls}>
          <input
            className={styles.slider}
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={sampling.temperature ?? 1}
            onChange={({ target }) => setSamplingSettings({ ...sampling, temperature: Number(target.value) })}
          />
          <input
            className={styles.numberInput}
            type="number"
            min={0}
            max={2}
            step={0.05}
            inputMode="decimal"
            placeholder={t('modelSamplingDefault')}
            value={tempText}
            onChange={({ target }) => {
              setTempText(target.value)
              updateField('temperature', target.value)
            }}
            onBlur={() => setTempText(sampling.temperature === undefined ? '' : String(sampling.temperature))}
          />
        </div>
      </div>
      <div className={styles.paramRow}>
        <div className={styles.paramLabel}>
          <span>Top P</span>
          <span className={styles.paramValue}>
            {sampling.topP === undefined ? t('modelSamplingDefault') : sampling.topP}
          </span>
        </div>
        <div className={styles.paramControls}>
          <input
            className={styles.slider}
            type="range"
            min={0.05}
            max={1}
            step={0.05}
            value={sampling.topP ?? 1}
            onChange={({ target }) => setSamplingSettings({ ...sampling, topP: Number(target.value) })}
          />
          <input
            className={styles.numberInput}
            type="number"
            min={0.01}
            max={1}
            step={0.05}
            inputMode="decimal"
            placeholder={t('modelSamplingDefault')}
            value={topPText}
            onChange={({ target }) => {
              setTopPText(target.value)
              updateField('topP', target.value)
            }}
            onBlur={() => setTopPText(sampling.topP === undefined ? '' : String(sampling.topP))}
          />
        </div>
      </div>
      <div className={styles.paramRow}>
        <div className={styles.paramLabel}>
          <span>Top K</span>
          <span className={styles.paramValue}>
            {sampling.topK === undefined ? t('modelSamplingDefault') : sampling.topK}
          </span>
        </div>
        <div className={styles.paramControls}>
          <input
            className={styles.slider}
            type="range"
            min={1}
            max={200}
            step={1}
            value={sampling.topK ?? 40}
            onChange={({ target }) => setSamplingSettings({ ...sampling, topK: Number(target.value) })}
          />
          <input
            className={styles.numberInput}
            type="number"
            min={1}
            max={500}
            step={1}
            inputMode="numeric"
            placeholder={t('modelSamplingDefault')}
            value={topKText}
            onChange={({ target }) => {
              setTopKText(target.value)
              updateField('topK', target.value)
            }}
            onBlur={() => setTopKText(sampling.topK === undefined ? '' : String(sampling.topK))}
          />
        </div>
      </div>
      <p>{t('modelSamplingHint')}</p>
    </div>
  )
}

const ImageModelSettings = () => {
  const t = useTranslate()
  const active = useSettings((state) => state.imageGeneration)
  const profiles = useSettings((state) => state.imageProfiles)
  const initialProvider = active?.provider ?? 'seedream'
  const initial = profiles[initialProvider]
  const [provider, setProvider] = useState<ImageProvider>(initialProvider)
  const [model, setModel] = useState(initial?.model ?? imageProviders[initialProvider].model)
  const [key, setKey] = useState('')
  const [workspaceId, setWorkspaceId] = useState(initial?.provider === 'qwen' ? initial.workspaceId : '')
  const [region, setRegion] = useState<QwenImageRegion>(initial?.provider === 'qwen' ? initial.region : 'cn-beijing')
  const saved = profiles[provider]
  const apiKey = key.trim() || saved?.apiKey || ''
  const modelId = model.trim()
  const workspace = workspaceId.trim()
  const canSave = !!apiKey && validImageModel(modelId)
    && (provider !== 'qwen' || !workspace || validQwenWorkspaceId(workspace))
  const providerLabel = (id: ImageProvider) => id === 'qwen' ? t('imageProviderQwen')
    : id === 'seedream' ? t('imageProviderSeedream') : imageProviders[id].name

  return (
    <>
      <label>
        {t('imageProvider')}
        <select value={provider} onChange={({ target }) => {
          const next = target.value as ImageProvider
          const profile = profiles[next]
          setProvider(next)
          setModel(profile?.model ?? imageProviders[next].model)
          setWorkspaceId(profile?.provider === 'qwen' ? profile.workspaceId : '')
          setRegion(profile?.provider === 'qwen' ? profile.region : 'cn-beijing')
          setKey('')
        }}>
          {(Object.keys(imageProviders) as ImageProvider[]).map((id) => (
            <option value={id} key={id}>{providerLabel(id)}</option>
          ))}
        </select>
      </label>
      <label>
        {t('imageModel')}
        {provider === 'qwen' ? (
          <select value={model} onChange={({ target }) => setModel(target.value)}>
            {qwenImageModels.map((id) => <option value={id} key={id}>{id}</option>)}
          </select>
        ) : <input value={model} onChange={({ target }) => setModel(target.value)} />}
      </label>
      {provider === 'qwen' ? <>
        <label>
          {t('imageQwenWorkspace')}
          <input value={workspaceId} autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder="llm-…" onChange={({ target }) => setWorkspaceId(target.value)} />
        </label>
        <p>{t('imageQwenWorkspaceHint')}</p>
        {workspace ? <label>
          {t('imageQwenRegion')}
          <select value={region} onChange={({ target }) => setRegion(target.value as QwenImageRegion)}>
            <option value="cn-beijing">{t('imageRegionBeijing')}</option>
            <option value="ap-southeast-1">{t('imageRegionSingapore')}</option>
          </select>
        </label> : null}
      </> : null}
      <label>
        {t('imageApiKey')}
        <input type="password" autoComplete="off" value={key}
          placeholder={saved ? t('modelKeySaved') : t('apiKeyPlaceholder')}
          onChange={({ target }) => setKey(target.value)} />
      </label>
      <div className={styles.actions}>
        <Button size="s" disabled={!canSave} onClick={() => {
          const fields = { apiKey, model: modelId }
          setImageGeneration(provider === 'qwen'
            ? { ...fields, provider, workspaceId: workspace, region: workspace ? region : 'cn-beijing' }
            : { ...fields, provider })
          setKey('')
        }}>{t('imageSave')}</Button>
        {active ? <Button size="s" variant="outlined" onClick={() => {
          setImageGeneration(null)
          setKey('')
        }}>{t('imageDisable')}</Button> : null}
      </div>
      <p role="status">{active ? t('imageEnabled', { provider: providerLabel(active.provider) }) : t('imageDisabled')}</p>
    </>
  )
}

const ProviderSettings = ({ provider }: { provider: ProviderId }) => {
  const t = useTranslate()
  const profile = useSettings((state) => state.providerProfiles[provider])
  const savedKey = useSettings((state) => getProviderKey(state, provider))
  const current = useSettings((state) => state.selectedModel)
  const config = providers[provider]
  const [key, setKey] = useState('')
  const [base, setBase] = useState(profile?.base ?? config.base)
  const [models, setModels] = useState(profile?.models ?? config.models)
  const [model, setModel] = useState(
    current.provider === provider ? current.model : (profile?.model ?? models[0] ?? '')
  )
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [anthropicAuth, setAnthropicAuth] = useState<AnthropicAuth>(profile?.anthropicAuth ?? 'api-key')
  const requestRef = useRef<AbortController | null>(null)
  const editableBase = ['kimi', 'glm', 'qwen', 'hunyuan', 'openai', 'claude', 'custom', 'custom-anthropic'].includes(provider)
  const validBase = validProviderBase(provider, base)
  const apiKey = key.trim() || savedKey
  useEffect(() => () => requestRef.current?.abort(), [])

  const refresh = async () => {
    if (!validBase || !apiKey) {
      return
    }
    const controller = new AbortController()
    requestRef.current?.abort()
    requestRef.current = controller
    setLoading(true)
    setStatus('')
    try {
      const catalog = await listProviderModels(provider, apiKey, controller.signal, validBase, anthropicAuth)
      if (controller.signal.aborted) {
        return
      }
      setModels(catalog)
      setModel((previous) => previous || catalog[0] || '')
      setStatus(
        catalog.length
          ? t('providerCatalogCount', { count: catalog.length })
          : t('providerCatalogEmpty')
      )
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : ''
        setStatus(message ? `${t('providerCatalogError')} ${message}` : t('providerCatalogError'))
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    }
  }

  return (
    <>
      <label>
        {t('modelApiKey', { provider: provider === 'custom-anthropic' ? t('modelCustomAnthropic') : config.name })}
        <input
          type="password"
          autoComplete="off"
          value={key}
          disabled={loading}
          placeholder={t(savedKey ? 'modelKeySaved' : 'apiKeyPlaceholder')}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      {editableBase ? (
        <label>
          {t('modelApiBase')}
          <input
            type="url"
            autoComplete="off"
            placeholder={provider === 'custom' || provider === 'custom-anthropic' ? 'https://example.com/v1' : undefined}
            value={base}
            disabled={loading}
            onChange={(event) => {
              setBase(event.target.value)
              setModels(config.models)
            }}
          />
          {!validBase ? <span role="alert">{t('modelInvalidBase')}</span> : null}
        </label>
      ) : null}
      {provider === 'custom-anthropic' ? (
        <>
          <p>{t('modelCustomAnthropicHint')}</p>
          <label>
            {t('modelAnthropicAuth')}
            <select value={anthropicAuth} disabled={loading}
              onChange={({ target }) => setAnthropicAuth(target.value as AnthropicAuth)}>
              <option value="api-key">x-api-key</option>
              <option value="bearer">Authorization: Bearer</option>
            </select>
          </label>
        </>
      ) : null}
      <div className={styles.actions}>
        <Button
          variant="outlined"
          size="s"
          disabled={!apiKey || !validBase || loading}
          onClick={() => void refresh()}
        >
          {t(loading ? 'modelCatalogLoading' : 'modelCatalogRefresh')}
        </Button>
      </div>
      {models.length ? (
        <label>
          {t('modelCatalog')}
          <select
            value={models.includes(model) ? model : ''}
            onChange={(event) => setModel(event.target.value)}
          >
            <option value="">{t('modelChoose')}</option>
            {models.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label>
        {t('modelId')}
        <input
          value={model}
          onChange={(event) => setModel(event.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <div className={styles.actions}>
        <Button
          variant="primary"
          size="m"
          disabled={!validBase || !model.trim() || !apiKey || loading}
          onClick={() => {
            if (!validBase || !model.trim() || !apiKey) {
              return
            }
            if (provider === 'deepseek' && key.trim()) {
              setApiKey(key.trim())
            }
            setProviderProfile(provider, {
              apiKey: provider === 'deepseek' ? undefined : apiKey,
              base: validBase,
              models,
              model: model.trim(),
              ...(provider === 'custom-anthropic' ? { anthropicAuth } : {}),
            })
            setSelectedModel({ provider, model: model.trim() })
            setKey('')
            setStatus(t('modelApplied'))
          }}
        >
          {t('modelApply')}
        </Button>
      </div>
      {status ? <p role="status">{status}</p> : null}
    </>
  )
}
