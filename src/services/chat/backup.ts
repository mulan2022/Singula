import { formatDate } from '../../utils/format.js'
import * as db from './db.js'
import { saveChatMemory } from './memory.js'
import { appendHistory, replaceHistory, useChatStore } from './store.js'
import type { Session } from './types.js'

export { BackupError } from './history/errors.js'

// 导入、导出与全部删除串行处理，避免读取归档时数据被清空或两个替换事务交错。
let backupQueue: Promise<unknown> = Promise.resolve()

const enqueueBackup = <T>(run: () => Promise<T>): Promise<T> => {
  const task = backupQueue.then(run)
  backupQueue = task.catch(() => {})
  return task
}

const backupFileName = (date: Date) => `deepseek_data-${formatDate(date)}.zip`

/** 导出为历史会话导出格式的 ZIP，可再次导入。 */
export const exportHistory = (): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    // 列表和已加载内容保留导出开始时的快照；未打开的会话逐条读取，不填满详情缓存。
    const { sessions, sessionCache } = useChatStore.getState()
    async function* readSessions(): AsyncGenerator<Session> {
      for (const summary of sessions) {
        const session = Object.hasOwn(sessionCache, summary.id)
          ? sessionCache[summary.id]
          : await db.loadSession(summary.folderId, summary.id)
        if (!session) {
          throw new Error(`History session disappeared during export: ${summary.id}`)
        }
        // 详情读取期间可能重命名，归档标题与开始时的列表保持一致。
        yield { ...session, ...summary }
      }
    }
    const { exportArchive } = await import('./history/exportArchive.js')
    const now = new Date()
    const blob = await exportArchive(readSessions())
    return { name: backupFileName(now), blob }
  })

/**
 * 确认后将会话写入暂存。DeepSeek/Singula 归档替换文件夹历史，其他平台的对话按 ID 追加。
 * 返回实际写入的会话数。
 */
export const importHistory = (
  file: File,
  onProgress?: (entries: number | 'saving') => void,
  mode: 'replace' | 'append' = 'replace',
): Promise<number> => {
  const folderId = useChatStore.getState().activeFolderId
  return enqueueBackup(async () => {
    let count: number
    if (mode === 'append') {
      const { importExternalArchive } = await import('./history/importExternalArchive.js')
      count = await appendHistory(async () => {
        await importExternalArchive(file, folderId, onProgress)
        onProgress?.('saving')
      }, folderId)
    } else {
      const { checkArchiveFormat, importArchive } = await import('./history/importArchive.js')
      await checkArchiveFormat(file)
      count = await replaceHistory(async () => {
        onProgress?.(0)
        await importArchive(file, folderId, onProgress)
        onProgress?.('saving')
      }, folderId)
    }
    if (count === 0 && mode === 'append') { return count }
    try {
      saveChatMemory({ dreamNeedsSelection: true, nextDreamSessionIds: null }, folderId)
    } catch (error) {
      db.reportStorageError('reset Dream selection')(error)
    }
    return count
  })
}

/** 确认删除后调用：以空历史原子替换当前文件夹的本地会话与附件，保留 API Key 和其他设置。 */
export const clearHistory = (): Promise<void> => {
  const folderId = useChatStore.getState().activeFolderId
  return enqueueBackup(async () => {
    await replaceHistory(async () => {}, folderId, 'clear')
  })
}
