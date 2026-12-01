import { getVisibleMessages } from './branches.js'
import { loadSession, loadSessionSummaries } from './db.js'
import { RECALL_SESSION_LIMIT } from './recall.js'
import { getEditableReplyText } from './reply.js'
import type { Message } from './types.js'

export const MAX_CONTEXT_MESSAGES = 10
const ANCHOR_TEXT_LIMIT = 4_000
const NEIGHBOR_TEXT_LIMIT = 800

export type MemoryTranscriptContext = {
  sessionId: string
  title: string
  history: Message[]
  compactedHistory?: Message[]
  signal: AbortSignal
}

const transcript = (messages: readonly Message[]) => messages.flatMap((message) => {
  const text = message.role === 'user'
    ? message.heartbeat ? null : message.content
    : getEditableReplyText(message)
  const visible = text?.trim()
  return text && visible && (message.role !== 'assistant' || visible !== 'HEARTBEAT_OK')
    ? [{ message_id: message.id, role: message.role, text, created_at: message.createdAt }]
    : []
})

const currentTranscript = (context: MemoryTranscriptContext) =>
  transcript([...(context.compactedHistory ?? []), ...context.history])

export const transcriptSearchDocuments = async (
  folderId: string, context: MemoryTranscriptContext, crossChat: boolean,
) => {
  const current = crossChat ? currentTranscript(context) : transcript(context.compactedHistory ?? [])
  const documents = current.map((part) => ({
    ...part, kind: 'current_chat', title: context.title, session_id: context.sessionId,
    source: `${context.sessionId}:${part.message_id}`,
  }))
  if (!crossChat) {
    return documents
  }
  const summaries = (await loadSessionSummaries(folderId))
    .filter(({ id }) => id !== context.sessionId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECALL_SESSION_LIMIT)
  for (const summary of summaries) {
    context.signal.throwIfAborted()
    const session = await loadSession(folderId, summary.id)
    if (!session) {
      continue
    }
    for (const part of transcript(getVisibleMessages(session))) {
      documents.push({
        ...part, kind: 'chat', title: session.title, session_id: session.id,
        source: `${session.id}:${part.message_id}`,
      })
    }
  }
  return documents
}

export const fetchTranscript = async (
  folderId: string, target: { sessionId: string; messageId: string; before: number; after: number; offset: number },
  context: MemoryTranscriptContext, crossChat: boolean,
) => {
  let title = context.title
  let messages
  if (target.sessionId === context.sessionId) {
    messages = currentTranscript(context)
  } else {
    if (!crossChat) {
      return null
    }
    const session = await loadSession(folderId, target.sessionId)
    if (!session) {
      return null
    }
    title = session.title
    messages = transcript(getVisibleMessages(session))
  }
  context.signal.throwIfAborted()
  const index = messages.findIndex(({ message_id }) => message_id === target.messageId)
  if (index < 0 || target.offset >= messages[index].text.length) {
    return null
  }
  const start = Math.max(0, index - target.before)
  const end = index + target.after + 1
  return {
    session_id: target.sessionId,
    title,
    anchor_message_id: target.messageId,
    messages: messages.slice(start, end).map(({ text, ...message }) => {
      const anchor = message.message_id === target.messageId
      const offset = anchor ? target.offset : 0
      const next = offset + (anchor ? ANCHOR_TEXT_LIMIT : NEIGHBOR_TEXT_LIMIT)
      return {
        ...message,
        text: text.slice(offset, next),
        ...(offset ? { text_offset: offset } : {}),
        ...(next < text.length ? { next_text_offset: next } : {}),
      }
    }),
  }
}
