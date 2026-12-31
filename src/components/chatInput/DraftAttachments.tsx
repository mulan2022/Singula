import clsx from 'clsx'
import { memo, useMemo, useState } from 'react'
import { isHtmlFile } from '../../services/chat/htmlPlayer.js'
import { getActiveFolderId } from '../../services/chat/folderStorage.js'
import { FilePreview } from '../files/FilePreview.js'
import { useTranslate } from '../../i18n/index.js'
import { useUploads, type UploadTask } from '../../services/attachments.js'
import type { DraftAttachment } from '../../services/chat/drafts.js'
import { IconCloseFill14, IconRefreshOutline16 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { FileCard } from '../files/FileCard.js'
import styles from './ChatInput.module.css'

const UPLOADING: UploadTask = { status: 'uploading' }

/** 列表只随草稿附件变化更新；每张卡片独立订阅自己的上传状态。 */
export const DraftAttachments = memo(function DraftAttachments({
  items,
  useCloudFiles,
  onRetry,
  onRemove,
}: {
  items: DraftAttachment[]
  useCloudFiles: boolean
  onRetry: (id: string) => void
  onRemove: (id: string) => void
}) {
  if (items.length === 0) {
    return null
  }
  return (
    <div className={styles.attachments}>
      {items.map((item) => (
        <AttachmentItem
          key={item.id}
          item={item}
          useCloudFiles={useCloudFiles}
          onRetry={() => onRetry(item.id)}
          onRemove={() => onRemove(item.id)}
        />
      ))}
    </div>
  )
})

/** 输入框里的文件：图片显示缩略图，其余显示文件卡片 */
const AttachmentItem = ({
  item,
  useCloudFiles,
  onRetry,
  onRemove,
}: {
  item: DraftAttachment
  useCloudFiles: boolean
  onRetry: () => void
  onRemove: () => void
}) => {
  const t = useTranslate()
  const [preview, setPreview] = useState(false)
  const html = useMemo(() => isHtmlFile(item.file.name) ? {
    id: item.id, name: item.file.name, size: item.file.size, mimeType: 'text/html', isImage: false, serverId: null,
  } : null, [item])
  const task = useUploads((state) => useCloudFiles && !item.local ? state.tasks[item.id] ?? UPLOADING : undefined)
  const status = task?.status ?? 'done'
  const error = task?.status === 'error' ? t(task.error.key, task.error.params) : undefined
  // 过大、格式不支持等重试无效的失败只提示原因，需删除后再发送
  const retry = task?.status === 'error' && task.retryable ? onRetry : undefined
  const failed = status === 'error'
  const retryLabel = t('uploadRetry', { message: error ?? t('uploadFileStatusFailed') })
  // 「上传失败」只显示重试图标，其余原因写在图片上：可重试时在图标下方，不可重试时贴底
  const showReason = failed && error !== undefined && error !== t('uploadFileStatusFailed')
  return item.previewUrl ? (
    <div
      className={clsx(styles.attachment, failed && styles.attachmentFailed)}
      title={error ?? item.file.name}
    >
      <img src={item.previewUrl} alt={item.file.name} />
      {status === 'uploading' ? <div className={styles.uploading} /> : null}
      {failed && retry ? (
        <Tooltip content={retryLabel}>
          <button type="button" className={styles.failed} aria-label={retryLabel} onClick={retry}>
            <IconRefreshOutline16 />
            {showReason ? <span className={styles.failedReason}>{error}</span> : null}
          </button>
        </Tooltip>
      ) : null}
      {failed && !retry ? (
        <div className={clsx(styles.failed, styles.failedStatic)} aria-label={error}>
          {showReason ? <span className={styles.failedReason}>{error}</span> : null}
        </div>
      ) : null}
      <button
        type="button"
        className={clsx(styles.remove, failed && !retry && styles.invalidRemove)}
        aria-label={t('delete')}
        onClick={onRemove}
      >
        <IconCloseFill14 />
      </button>
    </div>
  ) : (
    <>
      <FileCard
        name={item.workspace ? t('workspaceFile') + item.file.name : item.file.name}
        size={item.file.size}
        status={status}
        error={error}
        onRetry={retry}
        onRemove={onRemove}
        onOpen={html ? () => setPreview(true) : undefined}
      />
      {preview && html && <FilePreview folder={getActiveFolderId()} file={html} draftHtml={item.file}
        onClose={() => setPreview(false)} />}
    </>
  )
}
