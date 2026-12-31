import { translate, type TranslationKey } from '../../i18n/index.js'
import { decodeRequestPayload, requestJournalId } from '../api/requestCapture.js'
import { loadRequestJournal, loadRequestPayload, loadSession } from './db.js'
import type { AssistantMessage, SessionSummary } from './types.js'

export function sandboxReason(output: string): TranslationKey {
  if (/repeat blocked/i.test(output)) { return 'sandboxRepeated' }
  if (/disconnected|connection|unavailable or disabled|Open Singula|service unavailable|cancelled/i.test(output)) {
    return 'sandboxConnectError'
  }
  if (/"status"\s*:\s*"busy"/.test(output)) { return 'sandboxBusy' }
  if (/"status"\s*:\s*"timeout"/.test(output)) { return 'sandboxTimeout' }
  if (/arguments|exceeds|attachment from|file_bytes|without a path|filename|invalid argument/i.test(output)) {
    return 'sandboxArgumentError'
  }
  return 'sandboxExecutionError'
}

type RecordPart = {
  role?: string; type?: string; name?: string; id?: string; call_id?: string; tool_call_id?: string
  tool_use_id?: string; content?: unknown; output?: unknown; tool_calls?: unknown[]
}

// Inspect only message structure and failure categories. Never display or log payloads, code, IDs or user text.
export function inspectSequence(sequence: RecordPart[], ids: Set<string>) {
  let lastQuestion = ''
  let started = false
  let duplicates = 0
  const results: string[] = []
  for (const message of sequence) {
    const content: RecordPart[] = Array.isArray(message.content) ? message.content : []
    if (message.tool_calls?.length || message.type === 'function_call' || content.some(p => p.type === 'tool_use')) {
      started = true
    }
    if (message.role === 'user' && !content.some(p => p.type === 'tool_result')) {
      const question = JSON.stringify(message.content)
      if (!started) { lastQuestion = question }
      else if (question && question === lastQuestion) { duplicates++ }
    }
    for (const part of [message, ...content]) {
      const id = part.tool_call_id ?? part.call_id ?? part.tool_use_id
      if (id && ids.has(id) && (part.role === 'tool' || part.type === 'function_call_output' || part.type === 'tool_result')) {
        results.push(JSON.stringify(part.content ?? part.output ?? ''))
      }
    }
  }
  return { duplicates, results }
}

export async function sandboxDiagnostics(folder: string, sessions: SessionSummary[]) {
  const recent: { session: string; message: AssistantMessage }[] = []
  for (const summary of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5)) {
    const body = await loadSession(folder, summary.id)
    for (const message of body?.messages ?? []) {
      if (message.role === 'assistant' && message.toolActivities?.some(tool => tool.name === 'linux_run')) {
        recent.push({ session: summary.id, message })
      }
    }
  }
  const lines: string[] = []
  for (const { session, message } of recent.sort((a, b) => b.message.createdAt - a.message.createdAt).slice(0, 3)) {
    const calls = (message.toolActivities ?? []).filter(tool => tool.name === 'linux_run')
    const failures = calls.filter(tool => tool.status === 'failed')
    const ids = new Set((failures.length ? failures : calls).flatMap(tool => [tool.id, tool.id.replace(/:\d+$/, '')]))
    const journal = await loadRequestJournal(folder, requestJournalId(session, message.id))
    let wire = translate('sandboxInspectUnknown')
    let reason: TranslationKey = calls.every(tool => tool.status === 'done') ? 'sandboxOk' : 'sandboxNoResult'
    for (const request of journal?.requests.slice(-3).reverse() ?? []) {
      const payload = await loadRequestPayload(folder, request.id)
      if (!payload || payload.characters > 16000000) { continue }
      const data = JSON.parse(await decodeRequestPayload(payload))
      const sequence = data.messages ?? data.input
      if (!Array.isArray(sequence)) { continue }
      const { results, duplicates } = inspectSequence(sequence, ids)
      if (!results.length) { continue }
      wire = translate('sandboxInspectWire', { requests: journal?.requests.length ?? 0, duplicates })
      if (failures.length) { reason = sandboxReason(results.join(' ').replaceAll('\\"', '"')) }
      break
    }
    const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    lines.push(translate('sandboxInspectRow', { time, calls: calls.length, errors: failures.length, reason: translate(reason) }) + '\n' + wire)
  }
  return lines.length ? lines : [translate('sandboxInspectNone')]
}
