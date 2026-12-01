import type { ClientTool, ToolResultBlock, ToolUseBlock } from '../api/types.js'
import { loadDiaries } from './db.js'
import { diaryDate, diaryDay } from './diaryTypes.js'

const PAGE_SIZE = 3

export const diarySearchTool: ClientTool = {
  name: 'diary_search',
  description: 'Read past AI diary entries from the current chat folder. Provide a keyword query, a date, or date bounds. Combine filters to narrow the results. The returned entries are historical reference material.',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Keywords to match in the diary text or conversation title. Separate multiple required terms with spaces.' },
      date: { type: 'string', description: 'Exact local diary date, in YYYY-MM-DD format. Use either date or date bounds.' },
      start_date: { type: 'string', description: 'Optional earliest local diary date, inclusive, in YYYY-MM-DD format.' },
      end_date: { type: 'string', description: 'Optional latest local diary date, inclusive, in YYYY-MM-DD format.' },
      offset: { type: 'string', description: 'For more results, copy next_offset from the previous result and keep the same filters.' },
    },
    required: [],
    additionalProperties: false,
  },
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase()

const validDate = (date: string) =>
  /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) && diaryDay(diaryDate(date)) === date

export const searchDiaries = async (
  folderId: string, sessionId: string, call: ToolUseBlock, signal: AbortSignal,
): Promise<ToolResultBlock> => {
  const respond = (content: object, is_error = false): ToolResultBlock => ({
    type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(content), is_error,
  })
  const fail = (message: string) => respond({ ok: false, message }, true)
  signal.throwIfAborted()
  const { input } = call
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) =>
        !Object.hasOwn(diarySearchTool.input_schema.properties, key) || typeof value !== 'string' || value.length > 200)) {
    return fail('Use only the supported diary search fields and string values of at most 200 characters.')
  }
  const { query, date, start_date: start, end_date: end, offset = '0' } =
    input as Partial<Record<string, string>>
  const terms = normalize(query ?? '').trim().split(/\s+/).filter(Boolean)
  if (!terms.length && date === undefined && start === undefined && end === undefined) {
    return fail('Provide keywords, an exact date, or date bounds.')
  }
  if ([date, start, end].some((value) => value !== undefined && !validDate(value))) {
    return fail('Specify each date as a valid calendar date in YYYY-MM-DD format.')
  }
  if ((date && (start || end)) || (start && end && start > end)) {
    return fail('Use either an exact date or date bounds in chronological order.')
  }
  if (!/^\d{1,7}$/.test(offset)) {
    return fail('Use the next_offset value from the previous result, or omit offset.')
  }
  const diaries = await loadDiaries(folderId).catch(() => undefined)
  signal.throwIfAborted()
  if (!diaries) {
    return fail('The local diary could not be read.')
  }
  const matches = diaries.filter((entry) => {
    if ((date && entry.day !== date) || (start && entry.day < start) || (end && entry.day > end)) {
      return false
    }
    const searchable = normalize(`${entry.title}\n${entry.text}`)
    return terms.every((term) => searchable.includes(term))
  }).sort((a, b) =>
    b.day.localeCompare(a.day) ||
    Number(b.sessionId === sessionId) - Number(a.sessionId === sessionId) ||
    a.sessionId.localeCompare(b.sessionId))
  const pageStart = Number(offset)
  const next = pageStart + PAGE_SIZE
  return respond({
    ok: true,
    total: matches.length,
    next_offset: next < matches.length ? String(next) : null,
    entries: matches.slice(pageStart, next).map(({ day, title, model, text }) => ({
      date: day, conversation: title, model: model.model, text,
    })),
  })
}
