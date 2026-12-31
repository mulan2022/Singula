import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { IconPhotoOutline16, IconSettingsOutline16, IconThinkOutline16 } from '../base/icons.js'
import { SettingsList, SettingsRow } from './SettingsList.js'
import { chatRoute, imageRoute, savedAddresses, sharedKey } from '../../services/apiCredentials.js'
import { showToast } from '../base/toastState.js'
import {
  imageProviders, isGatewayImage, isPinnedImage, qwenImageModels, validImageModel, validQwenWorkspaceId,
  type ImageProvider, type QwenImageRegion,
} from '../../services/api/imageProviders.js'
import { listProviderModels } from '../../services/api/providerClient.js'
import {
  connectModelGateway, disconnectModelGateway, restoreModelGateway, useModelGateway,
} from '../../services/api/modelGateway.js'
import {
  providerIds,
  gatewayModelBase,
  providers,
  validProviderBase,
  type AnthropicAuth,
  type ProviderId,
} from '../../services/api/providers.js'
import {
  getProviderKey,
  imageCredentialRoute,
  imageGatewayKey,
  setApiKey,
  setImageGeneration,
  setProviderProfile,
  setSamplingSettings,
  setSelectedModel,
  useSettings,
} from '../../services/settings.js'
import { Button } from '../base/Button.js'
import styles from './ModelSettings.module.css'

export type ModelPage = 'chat' | 'sampling' | 'image'

export const ModelSettings = ({ page, open }: {
  page?: ModelPage
  open: (page: ModelPage, title: TranslationKey) => void
}) => {
  const t = useTranslate()
  const current = useSettings(state => state.selectedModel)
  const image = useSettings(state => state.imageGeneration)
  const configured = useSettings(state => !!getProviderKey(state, current.provider))
  if (!page) {
    return (
      <SettingsList>
        <SettingsRow icon={<IconThinkOutline16 />} title={t('settingsChatModel')}
          subtitle={configured ? current.model : t('settingsKeyHint')}
          onClick={() => open('chat', 'settingsChatModel')} />
        <SettingsRow icon={<IconSettingsOutline16 />} title={t('modelSamplingTitle')}
          subtitle={t('settingsSamplingHint')} onClick={() => open('sampling', 'modelSamplingTitle')} />
        <SettingsRow icon={<IconPhotoOutline16 />} title={t('settingsImageModel')}
          subtitle={image?.model || t('memoryStatusOff')} onClick={() => open('image', 'settingsImageModel')} />
      </SettingsList>
    )
  }
  return <div className={styles.form}>
    {page === 'chat' ? <ChatModelSettings /> : page === 'sampling' ? <SamplingSettingsSection /> : <ImageModelSettings />}
  </div>
}

const ChatModelSettings = () => {
  const t = useTranslate()
  const current = useSettings(state => state.selectedModel)
  const [provider, selectProvider] = useState(current.provider)
  return (
    <>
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
      <ProviderSettings key={provider} provider={provider} />
      <p>{t('modelSharingNotice')}</p>
    </>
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
  const gatewayKey = useSettings((state) => imageGatewayKey(state.providerProfiles.custom))
  const route = useModelGateway((state) => state.route)
  const [imageIds, setImageIds] = useState<string[]>([])
  const [imageRefresh, setImageRefresh] = useState(0)
  const [imageLoading, setImageLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const gateway = provider === 'gateway'
  useEffect(() => {
    setImageIds([])
    setCatalogError('')
    setImageLoading(false)
    if (!gateway || !gatewayKey || route === 'offline') { return }
    const controller = new AbortController()
    setImageLoading(true)
    void listProviderModels('custom', gatewayKey, controller.signal, gatewayModelBase)
      .then((ids) => {
        if (!controller.signal.aborted) {
          setImageIds(ids.filter(isPinnedImage).sort())
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setCatalogError(error instanceof Error ? error.message : t('providerCatalogError'))
        }
      })
      .finally(() => { if (!controller.signal.aborted) { setImageLoading(false) } })
    return () => controller.abort()
  }, [gateway, gatewayKey, route, imageRefresh, t])
  const saved = profiles[provider]
  const modelId = model.trim()
  const workspace = workspaceId.trim()
  const routeKey = imageRoute(provider, workspace, region)
  const savedKey = saved && imageCredentialRoute(saved) === routeKey ? saved.apiKey : sharedKey(routeKey)
  const apiKey = gateway ? gatewayKey : key.trim() || savedKey
  const canSave = !!apiKey && (gateway ? imageIds.includes(modelId) : validImageModel(modelId))
    && (provider !== 'qwen' || !workspace || validQwenWorkspaceId(workspace))
  const providerLabel = (id: ImageProvider) => id === 'gateway' ? t('imageProviderGateway')
    : id === 'qwen' ? t('imageProviderQwen')
    : id === 'seedream' ? t('imageProviderSeedream') : imageProviders[id].name

  return (
    <>
      <label>
        {t('imageProvider')}
        <select name="image-provider" value={provider} onChange={({ target }) => {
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
        {gateway ? (
          <select name="gateway-image-model" value={imageIds.includes(model) ? model : ''}
            disabled={imageLoading || !imageIds.length} onChange={({ target }) => setModel(target.value)}>
            <option value="">{t(imageLoading ? 'modelCatalogLoading' : 'modelChoose')}</option>
            {Array.from(new Set(imageIds.map(id => id.split('/')[0]))).map(name => (
              <optgroup key={name} label={channelNames.get(name) ?? name}>
                {imageIds.filter(id => id.startsWith(name + '/')).map(id => (
                  <option key={id} value={id}>{id}</option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : provider === 'qwen' ? (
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
      {gateway ? <>
        <p>{!gatewayKey ? t('imageGatewayKey') : route === 'offline' ? t('modelGatewayOffline')
          : catalogError || (!imageLoading && (!imageIds.length || (model && !imageIds.includes(model)))
            ? t('imageGatewayMissing') : t('imageGatewayInfo'))}</p>
        <div className={styles.actions}>
          <Button size="s" variant="outlined" disabled={!gatewayKey || imageLoading || route === 'offline'}
            onClick={() => setImageRefresh(value => value + 1)}>{t('imageGatewayRefresh')}</Button>
        </div>
      </> : <label>
        {t('imageApiKey')}
        <input type="password" autoComplete="off" value={key}
          placeholder={savedKey ? t('modelKeySaved') : t('apiKeyPlaceholder')}
          onChange={({ target }) => setKey(target.value)} />
      </label>}
      {!gateway && <p>{t('modelSharedKey')}</p>}
      <div className={styles.actions}>
        <Button size="s" disabled={!canSave} onClick={() => {
          const fields = { apiKey, model: modelId }
          try {
            setImageGeneration(provider === 'qwen'
              ? { ...fields, provider, workspaceId: workspace, region: workspace ? region : 'cn-beijing' }
              : { ...fields, provider }, key)
          } catch {
            showToast({ key: 'modelKeySaveFailed', type: 'error' })
            return
          }
          setKey('')
        }}>{t('imageSave')}</Button>
        {active ? <Button size="s" variant="outlined" onClick={() => {
          setImageGeneration(null)
          setKey('')
        }}>{t('imageDisable')}</Button> : null}
      </div>
      <p role="status">{active ? t('imageEnabled', { provider: active.provider === 'gateway'
        ? providerLabel(active.provider) + ' · ' + active.model : providerLabel(active.provider) }) : t('imageDisabled')}</p>
    </>
  )
}

const ModelGatewaySettings = () => {
  const t = useTranslate()
  const { saved, connecting, route, error } = useModelGateway()
  const [offer, setOffer] = useState('')
  useEffect(() => { restoreModelGateway() }, [])
  const online = route !== 'offline'
  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <strong>{t('modelGatewayComputer')}</strong>
        <span role="status" data-testid="gateway-route" data-route={route}>
          {t(online ? route === 'lan' ? 'gatewayRouteLan' : route === 'p2p' ? 'gatewayRouteP2p'
            : route === 'ipv6' ? 'gatewayRouteIpv6' : route === 'direct' ? 'gatewayRouteDirect'
            : route === 'turn' ? 'gatewayRouteTurn'
            : route === 'relay' ? 'gatewayRouteRelay' : 'gatewayRouteTrying'
            : connecting ? 'codeConnecting' : saved ? 'modelGatewayDisconnected' : 'modelGatewayUnpaired')}
        </span>
      </div>
      {!online && !connecting ? (
        <label>
          {t('codeRelayPairing')}
          <input id="model-gateway-pairing" type="password" autoComplete="off" spellCheck={false}
            maxLength={4096} value={offer} onChange={event => setOffer(event.target.value)}
            placeholder={t(saved ? 'modelGatewaySaved' : 'codeRelayPairingPlaceholder')} />
        </label>
      ) : null}
      <div className={styles.actions}>
        {online || connecting ? (
          <Button size="s" variant="outlined" onClick={disconnectModelGateway}>{t('codeDisconnect')}</Button>
        ) : (
          <Button size="s" variant="outlined" disabled={!saved && !offer.trim()} onClick={() => {
            if (connectModelGateway(offer)) { setOffer('') }
          }}>{t('codeConnect')}</Button>
        )}
      </div>
      {error ? <p role="alert">{t('modelGatewayPairingError')}</p> : null}
      <p>{t('modelGatewayHint')}</p>
    </div>
  )
}

// CLIProxyAPI publishes both the original model and channel/model. Only group matching
// pairs so ordinary OpenAI-compatible catalogs with namespaced IDs remain intact.
const channelNames = new Map([
  ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['claude', 'Claude Code'],
  ['google-ultra', 'Google AI Ultra'], ['copilot', 'GitHub Copilot'], ['kimi', 'Kimi.com'],
  ['kimi-ai', 'Kimi.ai'], ['xai', 'xAI'], ['devin', 'Devin'], ['meta', 'Meta'],
])

const channelCatalog = (models: readonly string[]) => {
  const ids = new Set(models)
  const groups = new Map<string, string[]>([['', []]])
  const channelOf = (id: string) => {
    const slash = id.indexOf('/')
    const name = id.slice(0, slash)
    return slash > 0 && channelNames.has(name) && ids.has(id.slice(slash + 1)) ? name : ''
  }
  for (const id of models) {
    const name = channelOf(id)
    if (!groups.has(name)) { groups.set(name, []) }
    groups.get(name)?.push(id)
  }
  return { groups, channelOf }
}

const ProviderSettings = ({ provider }: { provider: ProviderId }) => {
  const t = useTranslate()
  const profile = useSettings((state) => state.providerProfiles[provider])
  const configuredKey = useSettings((state) => getProviderKey(state, provider))
  const current = useSettings((state) => state.selectedModel)
  const config = providers[provider]
  const [key, setKey] = useState('')
  const [addresses] = useState(() => savedAddresses(provider).filter(address => address !== gatewayModelBase))
  const [base, setBase] = useState(profile?.base ?? (config.base || (addresses.length === 1 ? addresses[0] : '')))
  const [models, setModels] = useState(() => {
    const saved = profile?.models ?? config.models
    return provider === 'custom' && base === gatewayModelBase ? saved.filter(id => !isGatewayImage(id)) : saved
  })
  const [model, setModel] = useState(
    current.provider === provider ? current.model : (profile?.model ?? models[0] ?? '')
  )
  const [emptyChannel, setEmptyChannel] = useState('')
  const { groups, channelOf } = channelCatalog(provider === 'custom' ? models : [])
  const grouped = groups.size > 1
  const channel = model ? channelOf(model) : groups.has(emptyChannel) ? emptyChannel : ''
  const missing = provider === 'custom' && models.length > 0 && !models.includes(model) &&
    channelNames.has(model.split('/')[0]) && model.includes('/') && (grouped || base === gatewayModelBase)
  const options = grouped ? missing ? [] : groups.get(channel) ?? [] : models
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [anthropicAuth, setAnthropicAuth] = useState<AnthropicAuth>(profile?.anthropicAuth ?? 'api-key')
  const requestRef = useRef<AbortController | null>(null)
  const editableBase = ['kimi', 'glm', 'qwen', 'hunyuan', 'openai', 'claude', 'custom', 'custom-anthropic'].includes(provider)
  const validBase = validProviderBase(provider, base)
  const savedKey = !validBase ? '' : validBase === (profile?.base ?? config.base)
    ? configuredKey : sharedKey(chatRoute(provider, validBase))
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
      const ids = await listProviderModels(provider, apiKey, controller.signal, validBase, anthropicAuth)
      const catalog = provider === 'custom' && validBase === gatewayModelBase ? ids.filter(id => !isGatewayImage(id)) : ids
      if (controller.signal.aborted) {
        return
      }
      const routes = provider === 'custom' ? channelCatalog(catalog).groups : undefined
      const split = routes && routes.size > 1
      setModels(catalog)
      setModel((previous) => previous || (split ? '' : catalog[0] || ''))
      setStatus(
        catalog.length
          ? t('providerCatalogCount', { count: split ? routes.get('')?.length ?? catalog.length : catalog.length })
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
      <p>{t('modelSharedKey')}</p>
      {provider === 'custom' ? (
        <>
          <div className={styles.actions}>
            <Button size="s" variant="outlined" disabled={loading} onClick={() => {
              const next = base === gatewayModelBase ? (addresses.length === 1 ? addresses[0] : '') : gatewayModelBase
              setKey('')
              setBase(next)
              setEmptyChannel('')
              setModel('')
              setModels([])
              setStatus('')
            }}>{t(base === gatewayModelBase ? 'modelGatewayDirect' : 'modelGatewayUse')}</Button>
          </div>
          {base === gatewayModelBase ? <ModelGatewaySettings /> : null}
        </>
      ) : null}
      {editableBase && base !== gatewayModelBase ? (
        <label>
          {t('modelApiBase')}
          <input
            type="url"
            list={addresses.length ? 'saved-api-addresses' : undefined}
            autoComplete="off"
            placeholder={provider === 'custom' || provider === 'custom-anthropic' ? 'https://example.com/v1' : undefined}
            value={base}
            disabled={loading}
            onChange={(event) => {
              setBase(event.target.value)
              setEmptyChannel('')
              setModels(config.models)
            }}
          />
          {addresses.length > 0 && <datalist id="saved-api-addresses">
            {addresses.map(address => <option value={address} key={address} />)}
          </datalist>}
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
      {grouped ? (
        <label>
          {t('modelChannel')}
          <select name="model-channel" value={missing ? '-' : channel} onChange={({ target }) => {
            const next = target.value
            const plain = channel || missing ? model.slice(model.indexOf('/') + 1) : model
            const candidate = next ? `${next}/${plain}` : plain
            setEmptyChannel(next)
            setModel(groups.get(next)?.includes(candidate) ? candidate : '')
            setStatus('')
          }}>
            {missing ? <option value="-" disabled>{t('modelChoose')}</option> : null}
            <option value="">{t('modelAutoRoute')}</option>
            {[...channelNames].map(([name, title]) => groups.has(name)
              ? <option key={name} value={name}>{title} ({groups.get(name)?.length})</option> : null)}
          </select>
        </label>
      ) : null}
      {missing ? <p role="alert">{t('modelChannelMissing')}</p> : null}
      {models.length ? (
        <label>
          {t('modelCatalog')}
          <select
            name="model-catalog"
            value={options.includes(model) ? model : ''}
            onChange={(event) => {
              setEmptyChannel(channel)
              setModel(event.target.value)
              setStatus('')
            }}
          >
            <option value="">{t('modelChoose')}</option>
            {options.map((id) => (
              <option key={id} value={id}>
                {channel ? id.slice(channel.length + 1) : id}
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
          disabled={!validBase || !model.trim() || !apiKey || loading || missing}
          onClick={() => {
            if (!validBase || !model.trim() || !apiKey) {
              return
            }
            try {
              if (provider === 'deepseek' && key.trim()) { setApiKey(key.trim()) }
              setProviderProfile(provider, {
                apiKey: provider === 'deepseek' ? undefined : apiKey,
                base: validBase,
                models,
                model: model.trim(),
                ...(provider === 'custom-anthropic' ? { anthropicAuth } : {}),
                ...((profile?.base ?? config.base) === validBase && profile?.reasoning
                  ? { reasoning: profile.reasoning } : {}),
              }, provider === 'deepseek' ? '' : key)
            } catch {
              setStatus(t('modelKeySaveFailed'))
              return
            }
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
