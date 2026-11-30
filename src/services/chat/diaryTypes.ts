import type { ModelSelection } from '../api/providers.js'

export type DiaryEntry = {
  folderId: string
  sessionId: string
  day: string
  title: string
  anchorMessageId: string
  model: ModelSelection
  text: string
  createdAt: number
}

export const diaryDay = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-')

export const diaryDate = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date)
}
