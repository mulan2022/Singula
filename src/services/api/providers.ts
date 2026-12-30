// Reserved, non-resolving origin. Intercepted before native HTTPS or fetch.
export const gatewayModelBase = 'https://singula-gateway.invalid/v1'
export const providers = {
  deepseek: {
    name: 'DeepSeek',
    base: 'https://api.deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  kimi: { name: 'Kimi', base: 'https://api.moonshot.cn/v1', models: [] },
  claude: { name: 'Claude', base: 'https://api.anthropic.com/v1', models: [] },
  openai: { name: 'OpenAI / ChatGPT', base: 'https://api.openai.com/v1', models: [] },
  gemini: {
    name: 'Gemini / Google',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: [],
  },
  glm: {
    name: 'GLM / 智谱',
    base: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-5', 'glm-4.7', 'glm-4.7-flash'],
  },
  qwen: {
    name: 'Qwen / 通义千问',
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-max', 'qwen-plus', 'qwen-flash'],
  },
  hunyuan: {
    name: '腾讯混元 / TokenHub',
    base: 'https://tokenhub.tencentmaas.com/v1',
    models: ['hy4-flash', 'hy4', 'hy3', 'hunyuan-role-latest', 'hy-role', 'hy-vision-2.0-instruct'],
  },
  grok: {
    name: 'Grok / xAI',
    base: 'https://api.x.ai/v1',
    models: ['grok-4.7', 'grok-4.6', 'grok-4.3'],
  },
  custom: { name: '自定义 / OpenAI 兼容', base: '', models: [] },
  'custom-anthropic': { name: '自定义 / Anthropic 兼容', base: '', models: [] },
} satisfies Record<string, { name: string; base: string; models: string[] }>

export type ProviderId = keyof typeof providers
export type ModelSelection = { provider: ProviderId; model: string }
export type AnthropicAuth = 'api-key' | 'bearer'
const standardEfforts = ['low', 'medium', 'high'] as const
const extendedEfforts = [...standardEfforts, 'xhigh'] as const
export const reasoningEfforts = [...extendedEfforts, 'max', 'enabled', 'disabled'] as const
export type ReasoningSettings = {
  showSummary?: boolean
  effort?: typeof reasoningEfforts[number]
}
// A Gateway effort selection also requests a summary unless explicitly hidden.
export const resolveReasoning = (base?: string, reasoning?: ReasoningSettings): ReasoningSettings | undefined =>
  base === gatewayModelBase && reasoning?.effort && reasoning.showSummary === undefined
    ? { ...reasoning, showSummary: true }
    : reasoning

type Effort = typeof reasoningEfforts[number]
// undefined means no control. An empty list still allows hiding returned summaries.
export const reasoningOptions = ({ provider, model }: ModelSelection): readonly Effort[] | undefined => {
  const id = model.toLowerCase().replace(/^models\//, '')
  switch (provider) {
    case 'custom': return extendedEfforts
    case 'openai':
      if (/^gpt-[1-4](?:\D|$)|^o1-(?:mini|preview)|-chat(?:-|$)/.test(id)) { return }
      if (/^o\d-pro/.test(id)) { return [] }
      if (/^gpt-6\.3-astra(?:-|$)/.test(id)) { return [...extendedEfforts, 'max'] }
      if (/^gpt-5-pro/.test(id)) { return ['high'] }
      if (/-pro(?:-|$)/.test(id)) { return ['medium', 'high', 'xhigh'] }
      return /^o\d|^gpt-5(?:\.1)?(?:-|$)/.test(id) ? standardEfforts : extendedEfforts
    case 'gemini':
      if (/^gemini-(?:1\.|2\.0)/.test(id)) { return }
      if (/^gemini-(?:helium|4-(?:neon|hydrogen))/.test(id)) { return extendedEfforts }
      return /^gemini-3(?:\.\d+)?-pro/.test(id) ? ['low', 'high'] : standardEfforts
    case 'grok':
      if (/non-reasoning/.test(id)) { return }
      if (/^grok-4\.3(?:-|$)/.test(id)) { return ['disabled', 'low', 'medium'] }
      if (/^grok-4\.5(?:-|$)/.test(id)) { return standardEfforts }
      return /^grok-4\.[67](?:-|$)/.test(id) ? extendedEfforts : []
    case 'kimi':
      if (/^kimi-k3\.2/.test(id)) { return [...extendedEfforts, 'max'] }
      if (/^kimi-k3/.test(id)) { return ['low', 'high', 'max'] }
      if (/^kimi-k2\.[56]/.test(id)) { return ['enabled', 'disabled'] }
      return id.includes('thinking') ? [] : undefined
    case 'glm':
      if (/^glm-5\.[34]/.test(id)) { return ['low', 'high', 'max'] }
      return /^glm-(?:4\.[567]|5(?:-|$))/.test(id) ? ['enabled', 'disabled'] : undefined
    case 'qwen':
      if (/instruct|non-thinking/.test(id)) { return }
      if (/thinking/.test(id)) { return [] }
      return /^qwen(?:[34]|-(?:plus|flash|max))/.test(id) ? ['enabled', 'disabled'] : undefined
    case 'hunyuan':
      if (/^hy4(?:-|$)/.test(id)) { return ['disabled', 'high'] }
      if (id === 'hy3') { return ['disabled', 'low', 'high'] }
  }
  return undefined
}

export const chatReasoning = (selection: ModelSelection, base?: string, saved?: ReasoningSettings) => {
  const options = reasoningOptions(selection)
  if (!options) { return undefined }
  const effort = saved?.effort && options.includes(saved.effort) ? saved.effort : undefined
  if (selection.provider === 'custom') {
    return resolveReasoning(base, saved && { ...saved, effort })
  }
  return { effort, showSummary: saved?.showSummary ?? true }
}

export type ProviderProfile = {
  apiKey?: string
  base?: string
  models?: string[]
  model?: string
  anthropicAuth?: AnthropicAuth
  reasoning?: ReasoningSettings
}
export type SamplingSettings = {
  temperature?: number
  topP?: number
  topK?: number
}

const clampRounded = (value: number, min: number, max: number, digits = 2) => {
  const factor = 10 ** digits
  return Math.round(Math.min(max, Math.max(min, value)) * factor) / factor
}

export const normalizeSampling = (raw: unknown): SamplingSettings => {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const { temperature, topP, topK } = raw as Record<string, unknown>
  const result: SamplingSettings = {}
  if (typeof temperature === 'number' && Number.isFinite(temperature)) {
    result.temperature = clampRounded(temperature, 0, 2, 2)
  }
  if (typeof topP === 'number' && Number.isFinite(topP)) {
    result.topP = clampRounded(topP, 0.01, 1, 2)
  }
  if (typeof topK === 'number' && Number.isFinite(topK)) {
    result.topK = Math.round(Math.min(500, Math.max(1, topK)))
  }
  return result
}

export const samplingRequestFields = (
  selection: ModelSelection,
  sampling?: SamplingSettings,
): { temperature?: number; top_p?: number; top_k?: number } => {
  if (!sampling) {
    return {}
  }
  const { provider, model } = selection
  if (provider === 'openai' && /^o\d/i.test(model)) {
    return {}
  }
  const out: { temperature?: number; top_p?: number; top_k?: number } = {}
  if (typeof sampling.temperature === 'number' && Number.isFinite(sampling.temperature)) {
    const maxTemp = provider === 'claude' || provider === 'glm' || provider === 'kimi'
      ? 1
      : provider === 'qwen'
        ? 1.99
        : 2
    out.temperature = clampRounded(sampling.temperature, 0, maxTemp, 2)
  }
  if (typeof sampling.topP === 'number' && Number.isFinite(sampling.topP)) {
    // Official Claude 4.x rejects requests that specify both temperature and top_p.
    if (!(provider === 'claude' && out.temperature !== undefined)) {
      const maxTopP = provider === 'glm' ? 0.99 : 1
      out.top_p = clampRounded(sampling.topP, 0.01, maxTopP, 2)
    }
  }
  if (
    typeof sampling.topK === 'number' &&
    Number.isFinite(sampling.topK) &&
    (provider === 'claude' || provider === 'custom-anthropic' || provider === 'custom')
  ) {
    out.top_k = Math.round(Math.min(500, Math.max(1, sampling.topK)))
  }
  return out
}

export const providerIds = Object.keys(providers) as ProviderId[]
export const isProvider = (value: unknown): value is ProviderId =>
  typeof value === 'string' && Object.hasOwn(providers, value)

export const defaultModel: ModelSelection = { provider: 'deepseek', model: 'deepseek-flash' }

export const usesDeepSeekWebTools = ({ provider, model }: ModelSelection) =>
  provider === 'deepseek' && model === 'deepseek-flash'

export const usesAnthropicMessages = (provider: ProviderId) => provider === 'claude' || provider === 'custom-anthropic'

/** Providers whose chat input exposes the DeepThink toggle. */
export const supportsThinkingToggle = (provider: ProviderId) =>
  provider === 'deepseek' || usesAnthropicMessages(provider)

/** Chat-completions providers whose reasoning models preserve prior-turn reasoning_content across turns. */
export const preservesChatReasoning = (provider: ProviderId) =>
  provider === 'kimi' || provider === 'glm' || provider === 'qwen' || provider === 'hunyuan' || provider === 'custom'

export const supportsProviderTools = ({ provider, model }: ModelSelection) =>
  provider !== 'hunyuan' || !/^(?:hy-mt|(?:hy|hunyuan)-role)/i.test(model)

/** For a custom route the caller selects a vision model. Provider aliases can be opaque. */
export const supportsLocalAttachments = (selection: ModelSelection) =>
  selection.provider !== 'deepseek' && supportsProviderTools(selection)

/** Official providers allow known hosts; custom relays use an explicit HTTPS base URL. */
export const validProviderBase = (provider: ProviderId, value: string): string | undefined => {
  const base = value.trim().replace(/\/+$/, '')
  if (provider === 'custom' || provider === 'openai' || usesAnthropicMessages(provider)) {
    try {
      const url = new URL(base)
      if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
        if (provider === 'custom-anthropic') {
          return url.pathname === '/' ? `${url.origin}/v1` : base.replace(/(\/v\d+)\/messages$/, '$1')
        }
        return base
      }
    } catch {
      // The settings form keeps the value editable until a valid URL is entered.
    }
    return undefined
  }
  if (base === providers[provider].base) {
    return base
  }
  if (provider === 'kimi' && base === 'https://api.moonshot.ai/v1') {
    return base
  }
  if (provider === 'hunyuan' && /^https:\/\/tokenhub(?:-intl)?\.tencentcloudmaas\.com\/v1$/.test(base)) {
    return base
  }
  if (provider === 'glm' && base === 'https://api.z.ai/api/paas/v4') {
    return base
  }
  if (
    provider === 'qwen' &&
    /^https:\/\/(?:dashscope-(?:intl|us)\.aliyuncs\.com|[a-z0-9-]+\.(?:cn-beijing|cn-hongkong|ap-southeast-1|ap-northeast-1|eu-central-1|us-east-1)\.maas\.aliyuncs\.com)\/compatible-mode\/v1$/.test(
      base
    )
  ) {
    return base
  }
  return undefined
}
