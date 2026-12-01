import * as db from '../db.js'
import type { Message, Session } from '../types.js'
import { BackupError, fail } from './errors.js'
import { ArchiveError, isZipFile, readArchive, readEntry } from './zipReader.js'

type Provider = 'openai' | 'claude'
type Turn = { role: 'user' | 'assistant'; text: string; time?: number }
type Conversation = {
  provider: Provider
  id?: string
  title?: string
  createdAt?: number
  updatedAt?: number
  turns: Turn[]
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
const string = (value: unknown) => typeof value === 'string' ? value : undefined

const timestamp = (value: unknown): number | undefined => {
  const ms = typeof value === 'number' ? Math.round(value * 1_000)
    : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? ms : undefined
}

const parseChatGpt = (chat: Record<string, unknown>, mapping: Record<string, unknown>): Conversation => {
  const active = string(chat.current_node)
  const fallback = () => {
    let latest: string | undefined
    let latestTime = -1
    for (const [key, value] of Object.entries(mapping)) {
      const time = timestamp(record(record(value)?.message)?.create_time) ?? 0
      if (time >= latestTime) {
        latest = key
        latestTime = time
      }
    }
    return latest
  }
  const visited = new Set<string>()
  const turns: Turn[] = []
  // Follow the selected conversation branch, walking through hidden nodes without importing them.
  let nodeId = active && Object.hasOwn(mapping, active) ? active : fallback()
  while (nodeId && Object.hasOwn(mapping, nodeId)) {
    if (visited.has(nodeId)) { return fail('backupIncomplete') }
    visited.add(nodeId)
    const node = record(mapping[nodeId])
    const message = record(node?.message)
    const role = record(message?.author)?.role
    const content = record(message?.content)
    const recipient = string(message?.recipient)
    const hidden = record(message?.metadata)?.is_visually_hidden_from_conversation === true
    if ((role === 'user' || role === 'assistant') && !hidden && (!recipient || recipient === 'all')) {
      const parts = content?.parts
      const type = content?.content_type
      const text = type === 'text' || type === 'multimodal_text' || type === undefined
        ? Array.isArray(parts) ? parts.filter((part): part is string => typeof part === 'string').join('\n\n') : ''
        : type === 'code' ? string(content?.text) ?? '' : ''
      if (text.trim()) { turns.push({ role, text, time: timestamp(message?.create_time) }) }
    }
    nodeId = string(node?.parent)
  }
  return {
    provider: 'openai', id: string(chat.id) ?? string(chat.conversation_id), title: string(chat.title),
    createdAt: timestamp(chat.create_time), updatedAt: timestamp(chat.update_time), turns: turns.reverse(),
  }
}

const parseClaude = (chat: Record<string, unknown>, messages: unknown[]): Conversation => ({
  provider: 'claude', id: string(chat.uuid), title: string(chat.name),
  createdAt: timestamp(chat.created_at), updatedAt: timestamp(chat.updated_at),
  turns: messages.flatMap((value): Turn[] => {
    const message = record(value)
    const sender = message?.sender
    if (sender !== 'human' && sender !== 'assistant') { return [] }
    const blocks = Array.isArray(message?.content) ? message.content : []
    const content = blocks.flatMap((value) => {
      const block = record(value)
      return block?.type === 'text' ? string(block.text) ?? '' : []
    }).filter((text) => text.trim()).join('\n\n')
    const text = content || string(message?.text) || ''
    return text.trim() ? [{ role: sender === 'human' ? 'user' : 'assistant', text, time: timestamp(message?.created_at) }] : []
  }),
})

const digest = async (value: string) => {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const toSession = async (chat: Conversation, folderId: string): Promise<Session | undefined> => {
  const turns: Turn[] = []
  for (const turn of chat.turns) {
    const last = turns.at(-1)
    if (last?.role === turn.role) {
      last.text += '\n\n' + turn.text
    } else if (last || turn.role === 'user') {
      turns.push({ ...turn })
    }
  }
  if (!turns.length) { return undefined }
  const id = 'import-' + chat.provider + '-' + await digest(chat.id || JSON.stringify(turns.map(({ role, text }) => [role, text])))
  const createdAt = chat.createdAt ?? turns.find((turn) => turn.time !== undefined)?.time ?? Date.now()
  const messages: Message[] = turns.map((turn, index) => {
    const common = { id: String(index + 1), createdAt: turn.time ?? createdAt }
    return turn.role === 'user'
      ? { ...common, role: 'user', content: turn.text, files: [] }
      : {
          ...common, role: 'assistant', model: null, provider: chat.provider, status: 'done', prefix: false,
          blocks: [{ type: 'text', text: turn.text }],
        }
  })
  return {
    id, folderId, title: chat.title?.trim() || turns[0].text.trim().slice(0, 70), createdAt,
    updatedAt: chat.updatedAt ?? messages.at(-1)?.createdAt ?? createdAt, messages,
  }
}

const readText = (blob: Blob) => blob.text().catch(() => fail('backupFileUnreadable'))

const readJson = async (blob: Blob): Promise<unknown> => {
  const text = await readText(blob)
  try {
    return JSON.parse(text)
  } catch {
    return fail('backupInvalidJson')
  }
}

const conversationPath = (path: string) => /(?:^|\/)conversations(?:[-_]\d+)?\.json$/i.test(path)

/** Only stages chat text. The caller commits all recognized conversations in one append transaction. */
export const importExternalArchive = async (
  file: File, folderId: string, onProgress?: (count: number) => void,
): Promise<void> => {
  const staged = new Set<string>()
  const stage = async (chat: Conversation) => {
    const session = await toSession(chat, folderId)
    if (session && !staged.has(session.id)) {
      await db.addStagingSession(session)
      staged.add(session.id)
      if (staged.size % 25 === 0) { onProgress?.(staged.size) }
    }
  }
  const importJson = async (blob: Blob) => {
    const payload = await readJson(blob)
    for (const value of Array.isArray(payload) ? payload : [payload]) {
      const chat = record(value)
      if (!chat) { continue }
      const mapping = record(chat.mapping)
      if (mapping) {
        await stage(parseChatGpt(chat, mapping))
      } else if (Array.isArray(chat.chat_messages)) {
        await stage(parseClaude(chat, chat.chat_messages))
      }
    }
  }

  onProgress?.(0)
  try {
    if (await isZipFile(file)) {
      for await (const entry of readArchive(file, conversationPath)) {
        await importJson(await readEntry(entry))
      }
    } else {
      await importJson(file)
    }
  } catch (error) {
    throw error instanceof ArchiveError ? new BackupError('backupIncomplete') : error
  }
  if (!staged.size) { fail('historyExternalUnrecognized') }
}
