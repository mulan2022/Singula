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
      <ImageModelSettings key={folderId} />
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
