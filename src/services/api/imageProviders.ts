export const imageProviders = {
  gateway: { name: 'Singula Gateway', model: '' },
  seedream: { name: 'Volcengine Seedream', model: 'doubao-seedream-5-5-261028' },
  qwen: { name: 'Alibaba Cloud Qwen-Image', model: 'qwen-image-3.0' },
  openai: { name: 'OpenAI GPT Image', model: 'gpt-image-2' },
  gemini: { name: 'Google Gemini · Nano Banana', model: 'gemini-3.1-flash-image' },
}

export type ImageProvider = keyof typeof imageProviders
export const qwenImageModels = ['qwen-image-3.0', 'qwen-image-3.0-pro'] as const
export const qwenImageRegions = ['cn-beijing', 'ap-southeast-1'] as const
export type QwenImageRegion = typeof qwenImageRegions[number]
export type ImageGenerationSettings = { model: string; apiKey: string } & (
  | { provider: 'qwen'; workspaceId: string; region: QwenImageRegion }
  | { provider: Exclude<ImageProvider, 'qwen'> }
)

export const isImageProvider = (value: unknown): value is ImageProvider =>
  typeof value === 'string' && Object.hasOwn(imageProviders, value)

export const validImageModel = (model: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)

export const isGatewayImage = (id: string) =>
  /^(?:[a-z0-9._-]{1,48}\/)?(?:gpt-image-[a-z0-9._-]+|gemini-(?:nano-banana-[a-z0-9._-]+|[a-z0-9._-]+-image(?:-preview)?))$/i.test(id)

export const isPinnedImage = (id: string) => isGatewayImage(id) && id.includes('/') && validImageModel(id.split('/')[1])

export const isQwenImageRegion = (value: unknown): value is QwenImageRegion =>
  qwenImageRegions.some((region) => value === region)

export const isQwenImageModel = (value: unknown) => qwenImageModels.some((model) => value === model)

export const validQwenWorkspaceId = (id: string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id)

export const imageReferenceLimit = (provider: ImageProvider) => provider === 'seedream' ? 10 : provider === 'qwen' ? 3 : 0
