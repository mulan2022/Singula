import { create } from 'zustand'
import { chatRoute, discoverCredentials, imageRoute, keepLegacyKey, saveSharedKey, sharedKey } from './apiCredentials.js'
import {
  isImageProvider, isPinnedImage, isQwenImageModel, isQwenImageRegion, validImageModel, validQwenWorkspaceId,
  type ImageGenerationSettings, type ImageProvider,
} from './api/imageProviders.js'
import type { TtsVoice } from './api/speech.js'
import {
  defaultModel, gatewayModelBase, isProvider, providerIds, providers, normalizeSampling, reasoningEfforts, validProviderBase,
  type ModelSelection, type ProviderId, type ProviderProfile, type SamplingSettings,
} from './api/providers.js'
import { normalizeLocation, type UserLocation } from './location.js'
import {
  getActiveFolderId,
  readFolderValue,
  writeFolderValue,
} from './chat/folderStorage.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'
export type CompactSettings = { enabled: boolean; preset: '200000' | '967000' | 'custom'; custom: number }

/** 本机设置，存 localStorage：API Key、语言、主题、位置、朗读音色、深度思考与智能搜索开关、侧边栏收起状态 */
type ImageProfiles = Partial<Record<ImageProvider, ImageGenerationSettings>>

export type DreamModel = ModelSelection & { base: string }

type Settings = {
  dreamModel: DreamModel | null
  apiKey: string | null
  imageGeneration: ImageGenerationSettings | null
  imageProfiles: ImageProfiles
  selectedModel: ModelSelection
  providerProfiles: Partial<Record<ProviderId, ProviderProfile>>
  sampling: SamplingSettings
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  toolSearch: boolean
  codeMode: boolean
  siderCollapsed: boolean
  compact: CompactSettings
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  imageGeneration: 'chat-demo:image-generation',
  selectedModel: 'chat-demo:selected-model',
  dreamModel: 'chat-demo:dream-model',
  providerProfiles: 'chat-demo:provider-profiles',
  sampling: 'chat-demo:sampling',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  toolSearch: 'chat-demo:tool-search',
  codeMode: 'chat-demo:code-mode',
  siderCollapsed: 'chat-demo:sider-collapsed',
  compact: 'chat-demo:compact',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const readModel = (folderId: string): ModelSelection => {
  try {
    const value = JSON.parse(readFolderValue(folderId, KEYS.selectedModel) ?? 'null')
    if (isProvider(value?.provider) && typeof value.model === 'string' && value.model.trim()) {
      return { provider: value.provider, model: value.model.trim() }
    }
  } catch {
    // Use the default if the saved selection is invalid.
  }
  return defaultModel
}

const readDreamModel = (folderId: string): DreamModel | null => {
  const saved = readFolderValue(folderId, KEYS.dreamModel)
  if (saved === null) { return { ...defaultModel, base: providers.deepseek.base } }
  try {
    const value = JSON.parse(saved)
    if (isProvider(value?.provider) && typeof value.model === 'string' && typeof value.base === 'string') {
      return { provider: value.provider, model: value.model, base: value.base }
    }
  } catch { /* A broken choice needs explicit reselection. */ }
  return null
}

const readProfiles = (folderId: string, resolveKeys = true): Settings['providerProfiles'] => {
  try {
    const saved = JSON.parse(readFolderValue(folderId, KEYS.providerProfiles) ?? '{}')
    const profiles: Settings['providerProfiles'] = {}
    for (const [provider, value] of Object.entries(saved ?? {})) {
      if (!isProvider(provider) || !value || typeof value !== 'object') {continue}
      const profile = value as ProviderProfile
      const base = typeof profile.base === 'string' ? validProviderBase(provider, profile.base) : undefined
      profiles[provider] = {
        apiKey: (!profile.base || base) && typeof profile.apiKey === 'string' ? profile.apiKey : undefined,
        model: typeof profile.model === 'string' ? profile.model : undefined,
        ...(provider === 'custom-anthropic' && profile.anthropicAuth === 'bearer'
          ? { anthropicAuth: 'bearer' as const } : {}),
        ...(profile.reasoning ? { reasoning: {
          showSummary: typeof profile.reasoning.showSummary === 'boolean' ? profile.reasoning.showSummary : undefined,
          effort: reasoningEfforts.find((value) => value === profile.reasoning?.effort),
        } } : {}),
        base,
        models: Array.isArray(profile.models)
          ? profile.models.filter((model): model is string => typeof model === 'string')
          : undefined,
      }
    }
    if (resolveKeys) {
      for (const provider of providerIds) {
        if (provider === 'deepseek' || profiles[provider]?.apiKey) { continue }
        const apiKey = sharedKey(chatRoute(provider, profiles[provider]?.base), folderId)
        if (apiKey) { profiles[provider] = { ...profiles[provider], apiKey } }
      }
    }
    return profiles
  } catch {
    return {}
  }
}

const readCompact = (folderId: string): CompactSettings => {
  try {
    const saved = JSON.parse(readFolderValue(folderId, KEYS.compact) ?? '{}')
    return {
      enabled: saved?.enabled === true,
      preset: saved?.preset === '967000' || saved?.preset === 'custom' ? saved.preset : '200000',
      custom: Number.isSafeInteger(saved?.custom) && saved.custom > 0 ? saved.custom : 200_000,
    }
  } catch {
    return { enabled: false, preset: '200000', custom: 200_000 }
  }
}

const readSampling = (folderId: string): SamplingSettings => {
  try {
    return normalizeSampling(JSON.parse(readFolderValue(folderId, KEYS.sampling) ?? '{}'))
  } catch {
    return {}
  }
}

const readImageProfile = (raw: unknown, resolveKeys: boolean, folderId: string): ImageGenerationSettings | null => {
  if (!raw || typeof raw !== 'object') { return null }
  const { provider, model, apiKey: saved, workspaceId = '', region } = raw as Record<string, unknown>
  if (provider === 'gateway') {
    return typeof model === 'string' && isPinnedImage(model) ? { provider, model, apiKey: '' } : null
  }
  if (!isImageProvider(provider) || typeof model !== 'string' || !validImageModel(model)) { return null }
  const route = imageRoute(provider, typeof workspaceId === 'string' ? workspaceId : '', typeof region === 'string' ? region : undefined)
  const apiKey = (typeof saved === 'string' && saved.trim()) || (resolveKeys ? sharedKey(route, folderId) : '')
  if (resolveKeys && !apiKey) { return null }
  if (provider === 'qwen') {
    if (!isQwenImageModel(model)) { return null }
    if (workspaceId === '') {
      return { provider, model, apiKey, workspaceId, region: 'cn-beijing' }
    }
    return typeof workspaceId === 'string' && validQwenWorkspaceId(workspaceId) && isQwenImageRegion(region)
      ? { provider, model, apiKey, workspaceId, region } : null
  }
  return { provider, model, apiKey }
}

const readImageGeneration = (folderId: string, resolveKeys = true): Pick<Settings, 'imageGeneration' | 'imageProfiles'> => {
  const imageProfiles: ImageProfiles = {}
  try {
    const raw: unknown = JSON.parse(readFolderValue(folderId, KEYS.imageGeneration) ?? 'null')
    const previous = readImageProfile(raw, resolveKeys, folderId)
    if (previous) {
      return { imageGeneration: previous, imageProfiles: { [previous.provider]: previous } }
    }
    if (!raw || typeof raw !== 'object') { return { imageGeneration: null, imageProfiles } }
    const { active, profiles } = raw as Record<string, unknown>
    for (const candidate of Object.values(profiles && typeof profiles === 'object' ? profiles : {})) {
      const profile = readImageProfile(candidate, resolveKeys, folderId)
      if (profile) { imageProfiles[profile.provider] = profile }
    }
    if (isImageProvider(active)) {
      return { imageGeneration: imageProfiles[active] ?? null, imageProfiles }
    }
  } catch {
    // Invalid or missing settings disable the image tool.
  }
  return { imageGeneration: null, imageProfiles }
}

// Only the custom Gateway profile owns the key. Resolve it again on folder or credential changes.
export const imageGatewayKey = (custom?: ProviderProfile, folderId = getActiveFolderId()) => {
  const key = custom?.base === gatewayModelBase ? custom.apiKey : sharedKey(chatRoute('custom', gatewayModelBase), folderId)
  return key && /^sk-local-[a-f0-9]{48}$/.test(key) ? key : ''
}

const bindImageKey = (active: ImageGenerationSettings | null, custom?: ProviderProfile, folderId?: string) =>
  active?.provider === 'gateway' ? { ...active, apiKey: imageGatewayKey(custom, folderId) } : active

export const imageCredentialRoute = (settings: ImageGenerationSettings) => settings.provider === 'qwen'
  ? imageRoute(settings.provider, settings.workspaceId, settings.region) : imageRoute(settings.provider)

export const setImageGeneration = (settings: ImageGenerationSettings | null, enteredKey = '') => {
  const id = getActiveFolderId()
  if (settings && enteredKey.trim() && settings.provider !== 'gateway') {
    saveSharedKey(imageCredentialRoute(settings), enteredKey)
  }
  const { imageProfiles } = readImageGeneration(id, false)
  if (settings) {
    const old = imageProfiles[settings.provider]
    if (old && imageCredentialRoute(old) !== imageCredentialRoute(settings)) {
      keepLegacyKey(id, imageCredentialRoute(old), old.apiKey)
    }
    const override = old && imageCredentialRoute(old) === imageCredentialRoute(settings) ? old.apiKey : ''
    imageProfiles[settings.provider] = { ...settings, apiKey: override }
  }
  writeFolderValue(id, KEYS.imageGeneration, JSON.stringify({ active: settings?.provider ?? null, profiles: imageProfiles }))
  useSettings.setState({ imageGeneration: bindImageKey(settings, useSettings.getState().providerProfiles.custom),
    imageProfiles: readImageGeneration(id).imageProfiles })
}

type FolderSettings = Pick<Settings,
  'apiKey' | 'imageGeneration' | 'imageProfiles' | 'selectedModel' | 'dreamModel' | 'providerProfiles' | 'sampling' | 'thinking' | 'search' | 'toolSearch' | 'codeMode' | 'compact'>

export const readFolderSettings = (folderId: string): FolderSettings => {
  const selectedModel = readModel(folderId)
  const providerProfiles = readProfiles(folderId)
  const { imageGeneration, imageProfiles } = readImageGeneration(folderId)
  const profile = providerProfiles[selectedModel.provider]
  if (profile && !profile.model) { profile.model = selectedModel.model }
  return {
    apiKey: readFolderValue(folderId, KEYS.apiKey) || sharedKey(chatRoute('deepseek'), folderId) || null,
    imageProfiles,
    imageGeneration: bindImageKey(imageGeneration, providerProfiles.custom, folderId),
    selectedModel,
    dreamModel: readDreamModel(folderId),
    providerProfiles,
    sampling: readSampling(folderId),
    thinking: readFolderValue(folderId, KEYS.thinking) === 'true',
    search: readFolderValue(folderId, KEYS.search) === 'true',
    toolSearch: readFolderValue(folderId, KEYS.toolSearch) !== 'false',
    codeMode: readFolderValue(folderId, KEYS.codeMode) !== 'false',
    compact: readCompact(folderId),
  }
}

export const useSettings = create<Settings>(() => ({
  ...readFolderSettings(getActiveFolderId()),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
}))

/** 回复与压缩全部停止后调用，避免把新文件夹配置用于旧请求。 */
export const activateSettingsFolder = (folderId: string) => {
  discoverCredentials()
  useSettings.setState(readFolderSettings(folderId))
}

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setApiKey = (apiKey: string | null) => {
  saveSharedKey(chatRoute('deepseek'), apiKey)
  useSettings.setState({ apiKey: apiKey?.trim() || null })
}

export const getProviderKey = (settings: Pick<Settings, 'apiKey' | 'providerProfiles'>, provider: ProviderId): string =>
  provider === 'deepseek' ? settings.apiKey ?? '' : settings.providerProfiles[provider]?.apiKey ?? ''

export const setDreamModel = ({ provider, model, base }: DreamModel) => {
  const dreamModel = { provider, model, base }
  const id = getActiveFolderId()
  const saved = JSON.stringify(dreamModel)
  writeFolderValue(id, KEYS.dreamModel, saved)
  if (readFolderValue(id, KEYS.dreamModel) !== saved) { return false }
  useSettings.setState({ dreamModel })
  return true
}

export const setSelectedModel = (selectedModel: ModelSelection) => {
  writeFolderValue(getActiveFolderId(), KEYS.selectedModel, JSON.stringify(selectedModel))
  useSettings.setState({ selectedModel })
}

export const setProviderProfile = (provider: ProviderId, profile: ProviderProfile, enteredKey = '') => {
  const id = getActiveFolderId()
  const route = chatRoute(provider, profile.base)
  if (enteredKey.trim()) { saveSharedKey(route, enteredKey) }
  // Persist the folder's model metadata, never a copy of its resolved global key.
  const raw = readProfiles(id, false)
  const old = raw[provider]
  if (old && chatRoute(provider, old.base) !== route) {
    keepLegacyKey(id, chatRoute(provider, old.base), old.apiKey)
  }
  const override = old && chatRoute(provider, old.base) === route ? old.apiKey : undefined
  raw[provider] = { ...profile, apiKey: override }
  writeFolderValue(id, KEYS.providerProfiles, JSON.stringify(raw))
  const providerProfiles = readProfiles(id)
  useSettings.setState({ providerProfiles, imageGeneration: bindImageKey(useSettings.getState().imageGeneration, providerProfiles.custom) })
}

export const setThinking = (thinking: boolean) => {
  writeFolderValue(getActiveFolderId(), KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  writeFolderValue(getActiveFolderId(), KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setToolSearch = (toolSearch: boolean) => {
  writeFolderValue(getActiveFolderId(), KEYS.toolSearch, String(toolSearch))
  useSettings.setState({ toolSearch })
}

export const setCodeMode = (codeMode: boolean) => {
  writeFolderValue(getActiveFolderId(), KEYS.codeMode, String(codeMode))
  useSettings.setState({ codeMode })
}

export const setCompactSettings = (update: Partial<CompactSettings>) => {
  const compact = { ...useSettings.getState().compact, ...update }
  writeFolderValue(getActiveFolderId(), KEYS.compact, JSON.stringify(compact))
  useSettings.setState({ compact })
}

export const setSamplingSettings = (next: SamplingSettings) => {
  const sampling = normalizeSampling(next)
  const hasValue = sampling.temperature !== undefined || sampling.topP !== undefined || sampling.topK !== undefined
  writeFolderValue(getActiveFolderId(), KEYS.sampling, hasValue ? JSON.stringify(sampling) : null)
  useSettings.setState({ sampling })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}
