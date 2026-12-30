import { isImageProvider, type ImageProvider } from './api/imageProviders.js'
import { isProvider, providerIds, providers, validProviderBase, type ProviderId } from './api/providers.js'
import { getActiveFolderId, LEGACY_CREDENTIALS, readFolderValue, retainedFolderIds, scopedStorageKey } from './chat/folderStorage.js'

// Only credentials are shared. A changed relay path, region or workspace is a
// different destination, even when the hostname or model ID stays the same.
const shared = 'chat-demo:shared-credentials-v1'
const deep = 'chat-demo:api-key'
const chat = 'chat-demo:provider-profiles'
const image = 'chat-demo:image-generation'
const keys = [deep, chat, image, LEGACY_CREDENTIALS]
type Entry = { apiKey?: string; base?: string; provider?: string; workspaceId?: string; region?: string }
type KeyMap = Map<string, string>

export const chatRoute = (provider: ProviderId, base: string = providers[provider].base) => {
  const address = typeof base === 'string' && validProviderBase(provider, base)
  return address ? JSON.stringify(['chat', provider, address]) : ''
}

export const imageRoute = (provider: ImageProvider, workspace = '', region = 'cn-beijing') =>
  provider === 'gateway' ? '' : JSON.stringify(['image', provider,
    ...(provider === 'qwen' ? [workspace, workspace ? region : 'cn-beijing'] : [])])

const parseKeys = (raw: string | null): KeyMap => {
  const entries = JSON.parse(raw ?? '[]')
  if (!Array.isArray(entries) || !entries.every(pair => Array.isArray(pair) && pair.length === 2 &&
    typeof pair[0] === 'string' && typeof pair[1] === 'string')) { throw new Error('Invalid credential store') }
  return new Map(entries)
}
const readShared = () => parseKeys(localStorage.getItem(shared))
export const exportSharedKeys = () => JSON.stringify([...readShared()])

// A profile only holds one endpoint. Keep a differing old key when the user
// temporarily switches to another relay or image workspace in this folder.
export function keepLegacyKey(folder: string, route: string, key?: string) {
  if (!route || !key || readShared().get(route) === key) { return }
  const name = scopedStorageKey(folder, LEGACY_CREDENTIALS)
  const entries = parseKeys(localStorage.getItem(name))
  entries.set(route, key)
  localStorage.setItem(name, JSON.stringify([...entries]))
}

// Older releases embedded credentials in each provider's model configuration.
// Keep differing local keys until an explicit key edit, including after QR import.
function mapKeys(name: string, raw: string | null, map: (route: string, key: string) => string): string | null {
  if (name === deep) { return map(chatRoute('deepseek'), raw ?? '') || null }
  if (name === LEGACY_CREDENTIALS && raw) {
    const entries = parseKeys(raw)
    for (const [route, key] of entries) {
      if (!map(route, key)) { entries.delete(route) }
    }
    return entries.size ? JSON.stringify([...entries]) : null
  }
  if (!raw || (name !== chat && name !== image)) { return raw }
  let data
  try { data = JSON.parse(raw) } catch { return raw }
  if (!data || typeof data !== 'object') { return raw }
  const entries = name === chat ? data : data.profiles ?? [data]
  let changed = false
  for (const [id, item] of Object.entries<Entry>(entries)) {
    if (!item || typeof item !== 'object') { continue }
    const route = name === chat
      ? isProvider(id) && id !== 'deepseek' && chatRoute(id, item.base)
      : isImageProvider(item.provider) && imageRoute(item.provider, item.workspaceId, item.region)
    if (!route) { continue }
    const previous = typeof item.apiKey === 'string' ? item.apiKey : ''
    const next = map(route, previous)
    if (next === previous) { continue }
    if (next) { item.apiKey = next } else { delete item.apiKey }
    changed = true
  }
  return changed ? JSON.stringify(data) : raw
}

// Pick a default for folders without credentials. Never replace an existing
// default or a folder's old key on startup, model changes or imports.
export function discoverCredentials(imported?: string) {
  try {
    const defaults = readShared()
    const size = defaults.size
    if (imported) {
      for (const [route, key] of parseKeys(imported)) {
        if (key && !defaults.has(route)) { defaults.set(route, key) }
      }
    }
    const ids = new Set([getActiveFolderId(), ...retainedFolderIds()])
    for (const id of ids) {
      for (const name of keys) {
        mapKeys(name, readFolderValue(id, name), (route, key) => {
          if (key.trim() && !defaults.has(route)) { defaults.set(route, key.trim()) }
          return key
        })
      }
    }
    if (defaults.size !== size) { localStorage.setItem(shared, JSON.stringify([...defaults])) }
  } catch { /* Existing folder keys remain usable if storage is unavailable. */ }
}

export const sharedKey = (route: string, folder = getActiveFolderId()) => {
  if (!route) { return '' }
  try {
    return parseKeys(readFolderValue(folder, LEGACY_CREDENTIALS)).get(route) ?? readShared().get(route) ?? ''
  } catch { return '' }
}

export const savedAddresses = (provider: ProviderId): string[] => {
  try {
    return [...readShared().keys()].flatMap(route => {
      const [kind, id, base] = JSON.parse(route)
      return kind === 'chat' && id === provider && chatRoute(provider, base) === route ? [base as string] : []
    })
  } catch { return [] }
}

export function saveSharedKey(route: string, key: string | null) {
  if (!route) { throw new Error('Invalid credential destination') }
  const defaults = readShared()
  if (key?.trim()) { defaults.set(route, key.trim()) } else { defaults.delete(route) }
  const changes = new Map<string, string | null>()
  // Clear only the edited route's overrides, including pre-folder storage.
  for (const id of [null, ...retainedFolderIds()]) {
    for (const name of keys) {
      const storageKey = id === null ? name : scopedStorageKey(id, name)
      const previous = localStorage.getItem(storageKey)
      const next = mapKeys(name, previous, (target, original) => target === route ? '' : original)
      if (previous !== next) { changes.set(storageKey, next) }
    }
  }
  changes.set(shared, JSON.stringify([...defaults]))
  const undo = new Map<string, string | null>()
  const put = (name: string, value: string | null) => {
    if (value === null) { localStorage.removeItem(name) } else { localStorage.setItem(name, value) }
  }
  try {
    for (const [name, value] of changes) {
      undo.set(name, localStorage.getItem(name))
      put(name, value)
    }
  } catch (error) {
    for (const [name, value] of [...undo].reverse()) { put(name, value) }
    throw error
  }
}

// Preserve the original wire format so older phones can import these profiles.
export function transferSetting(folder: string, name: string) {
  const raw = readFolderValue(folder, name)
  if (!keys.includes(name)) { return raw }
  const defaults = readShared()
  for (const [route, key] of parseKeys(readFolderValue(folder, LEGACY_CREDENTIALS))) {
    defaults.set(route, key)
  }
  const resolved = mapKeys(name, raw, (route, key) => key || defaults.get(route) || '')
  if (name !== chat) { return resolved }
  const profiles = JSON.parse(resolved ?? '{}')
  for (const provider of providerIds) {
    if (profiles[provider] || provider === 'deepseek') { continue }
    const apiKey = defaults.get(chatRoute(provider))
    if (apiKey) { profiles[provider] = { apiKey } }
  }
  return Object.keys(profiles).length ? JSON.stringify(profiles) : resolved
}
