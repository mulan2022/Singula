import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import {
  cancelUpload,
  inlineImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import type { FileAttachment } from './types.js'
import type { ModelSelection } from '../api/providers.js'
import { getActiveFolderId } from './folderStorage.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
  local: boolean
  workspace: boolean
}

type Draft = { text: string; attachments: DraftAttachment[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

type DraftKey = string
const draftKey = (sessionId: string | null, folderId = getActiveFolderId()): DraftKey =>
  JSON.stringify([folderId, sessionId])

/** 草稿只保存在本次页面的内存中，按文件夹和会话隔离；null 是新对话的草稿。 */
export const useDrafts = create<{ drafts: Map<DraftKey, Draft> }>(() => ({
  drafts: new Map(),
}))

export const getDraft = (sessionId: string | null, folderId = getActiveFolderId()): Draft =>
  useDrafts.getState().drafts.get(draftKey(sessionId, folderId)) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const key = draftKey(sessionId)
    const draft = update(state.drafts.get(key) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length > 0) {
      drafts.set(key, draft)
    } else {
      drafts.delete(key)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) =>
  updateDraft(sessionId, (draft) => ({ ...draft, text }))

const upload = (attachment: DraftAttachment, apiKey: string) => {
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/** 整批校验通过后才创建预览和开始上传。 */
export const addDraftFiles = (
  sessionId: string | null,
  files: File[],
  selection: ModelSelection,
  apiKey?: string
): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const images = new Set(files.filter(file => inlineImage(selection, file)))
  const error = validateFiles([...images], getDraft(sessionId).attachments.length + files.length - images.size)
  if (error) {
    return error
  }
  const added = files.map((file): DraftAttachment => {
    const image = images.has(file)
    return {
      id: createId(),
      file,
      isImage: image,
      previewUrl: image ? URL.createObjectURL(file) : null,
      workspace: !image,
      local: !image || apiKey === undefined,
    }
  })
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  if (apiKey !== undefined) {
    added.filter(item => !item.workspace).forEach((attachment) => upload(attachment, apiKey))
  }
  return null
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  apiKey: string
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment && !attachment.workspace) {
    upload(attachment, apiKey)
  }
}

/** 发送按钮和实际提交共用规则：有内容，且全部附件已上传成功。 */
export const prepareDraftMessage = (draft: Draft, tasks: Record<string, UploadTask>, useCloudFiles: boolean) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (useCloudFiles && !attachment.local && (task?.status !== 'done' || !task.serverId)) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId: useCloudFiles && task?.status === 'done' ? task.serverId : null,
      name: attachment.file.name,
      workspace: attachment.workspace,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

const releaseAttachment = (attachment: DraftAttachment, cancel: boolean) => {
  if (cancel) {
    cancelUpload(attachment.id)
  }
  if (attachment.previewUrl) {
    URL.revokeObjectURL(attachment.previewUrl)
  }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  releaseAttachment(attachment, true)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送成功后原件与 serverId 已交给会话，释放预览但保留上传完成态。 */
export const clearSentDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, false))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, true))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

export const moveDraft = (
  fromFolderId: string,
  sessionId: string,
  toFolderId: string,
  nextSessionId: string,
) => {
  const fromKey = draftKey(sessionId, fromFolderId)
  const drafts = new Map(useDrafts.getState().drafts)
  const existing = drafts.get(fromKey)
  if (!existing) {
    return
  }
  drafts.delete(fromKey)
  drafts.set(draftKey(nextSessionId, toFolderId), existing)
  useDrafts.setState({ drafts })
}

export const clearFolderDrafts = (folderId: string) => {
  const drafts = new Map(useDrafts.getState().drafts)
  for (const [key, draft] of drafts) {
    const [owner] = JSON.parse(key) as [string, string | null]
    if (owner === folderId) {
      draft.attachments.forEach((attachment) => releaseAttachment(attachment, true))
      drafts.delete(key)
    }
  }
  useDrafts.setState({ drafts })
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => releaseAttachment(attachment, true))
  }
  useDrafts.setState({ drafts: new Map() })
}
