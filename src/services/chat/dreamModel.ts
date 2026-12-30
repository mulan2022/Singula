import { isGatewayImage } from '../api/imageProviders.js'
import {
  gatewayModelBase, providerIds, providers, resolveReasoning, supportsProviderTools, validProviderBase,
  type AnthropicAuth, type ReasoningSettings,
} from '../api/providers.js'
import { getProviderKey, useSettings, type DreamModel } from '../settings.js'
import { getActiveFolderId } from './folderStorage.js'

type Settings = ReturnType<typeof useSettings.getState>
export type DreamTarget = DreamModel & {
  apiKey: string
  anthropicAuth?: AnthropicAuth
  reasoning?: ReasoningSettings
}

// List only saved routes. Never switch to a different API when a saved model disappears.
export const dreamChoices = (settings: Settings): DreamModel[] => providerIds.flatMap(provider => {
  const profile = settings.providerProfiles[provider]
  const base = validProviderBase(provider, profile?.base ?? providers[provider].base)
  const key = getProviderKey(settings, provider).trim()
  if (!base || !key || (base === gatewayModelBase && (provider !== 'custom' || !/^sk-local-[a-f0-9]{48}$/.test(key)))) {
    return []
  }
  const models = new Set([
    ...(profile?.models ?? providers[provider].models),
    profile?.model,
    settings.selectedModel.provider === provider ? settings.selectedModel.model : undefined,
  ])
  return [...models].flatMap(model => {
    if (!model?.trim() || isGatewayImage(model) || !supportsProviderTools({ provider, model })) { return [] }
    if (/(?:^|[-_/])(?:embeddings?|rerank|tts|asr|image-generation|video-generation)(?:$|[-_/])/i.test(model)) { return [] }
    return [{ provider, model, base }]
  })
})

export const matchesDreamModel = (a: DreamModel, b: DreamModel | null) =>
  a.provider === b?.provider && a.model === b.model && a.base === b.base

export const dreamTarget = (folderId: string): DreamTarget | undefined => {
  if (getActiveFolderId() !== folderId) { return }
  const settings = useSettings.getState()
  const model = dreamChoices(settings).find(option => matchesDreamModel(option, settings.dreamModel))
  if (!model) { return }
  const profile = settings.providerProfiles[model.provider]
  return {
    ...model, apiKey: getProviderKey(settings, model.provider).trim(), anthropicAuth: profile?.anthropicAuth,
    reasoning: model.provider === 'custom' ? resolveReasoning(model.base, profile?.reasoning) : undefined,
  }
}

export const dreamTargetCurrent = (folderId: string, target: DreamTarget) => {
  const current = dreamTarget(folderId)
  return !!current && matchesDreamModel(target, current) && current.apiKey === target.apiKey &&
    current.anthropicAuth === target.anthropicAuth && current.reasoning?.effort === target.reasoning?.effort &&
    current.reasoning?.showSummary === target.reasoning?.showSummary
}
