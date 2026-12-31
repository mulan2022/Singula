import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { runHistory, type HistoryTable, type HistoryTx, type HistoryMode } from './historyStorage.js'
import { hasNativeHistory, readFileSlice } from './historyNative.js'
import {
  DEFAULT_FOLDER_ID,
  DEFAULT_FOLDER_NAME,
  toSessionSummary,
  type ChatFolder,
  type Session,
  type SessionSummary,
} from './types.js'
import { favoriteId, type FavoriteSnapshot, type FavoriteSummary } from './favoriteTypes.js'
import { createFavoriteSnapshot } from './favoriteSnapshot.js'
import { requestJournalId, type RequestJournal, type RequestPayload } from '../api/requestCapture.js'
import type { DiaryEntry } from './diaryTypes.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 15

/** 文件原件按 [folderId, id] 存储，同一文件夹内引用同一 id 的消息共用一份。 */
export type StoredFile = {
  id: string
  folderId: string
  blob: Blob
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[] }
type StoredRequestJournal = RequestJournal & { folderId: string }
type StoredRequestPayload = RequestPayload & { folderId: string }
type FolderKey = [string, string]

export interface ChatDB extends DBSchema {
  folders: { key: string; value: ChatFolder }
  diaries: {
    key: [string, string, string]
    value: DiaryEntry
    indexes: { folderId: string; folderSession: FolderKey }
  }
  requestJournals: {
    key: FolderKey
    value: StoredRequestJournal
    indexes: { folderId: string; sessionId: string; folderSession: FolderKey }
  }
  requestPayloads: {
    key: FolderKey
    value: StoredRequestPayload
    indexes: {
      folderId: string
      sessionId: string
      journalId: string
      folderSession: FolderKey
      folderJournal: FolderKey
    }
  }
  favorites: { key: string; value: FavoriteSummary }
  favoriteSnapshots: { key: string; value: FavoriteSnapshot }
  sessions: { key: FolderKey; value: Session; indexes: { folderId: string } }
  sessionSummaries: {
    key: FolderKey
    value: StoredSessionSummary
    indexes: { folderId: string; fileIds: string }
  }
  files: { key: FolderKey; value: StoredFile; indexes: { folderId: string } }
  /** 历史导入按文件夹暂存，提交时只替换目标文件夹的正式数据。 */
  sessionsStaging: { key: FolderKey; value: Session; indexes: { folderId: string } }
  filesStaging: { key: FolderKey; value: StoredFile; indexes: { folderId: string } }
}

type LegacySession = Omit<Session, 'folderId'> & { folderId?: string }
type LegacySummary = Omit<StoredSessionSummary, 'folderId'> & { folderId?: string }
type LegacyFile = Omit<StoredFile, 'folderId'> & { folderId?: string }
type LegacyJournal = Omit<StoredRequestJournal, 'folderId'> & { folderId?: string }
type LegacyPayload = Omit<StoredRequestPayload, 'folderId'> & { folderId?: string }
type LegacyFavorite = Omit<FavoriteSummary, 'sourceFolderId'>
type LegacyFavoriteSnapshot = Omit<FavoriteSnapshot, 'session'> & { session: LegacySession }

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

export const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        (message.files ?? []).map((file) => file.id)
      )
    ),
  ],
})

const history = <R>(names: HistoryTable[], mode: HistoryMode, work: (tx: HistoryTx) => Promise<R>) =>
  runHistory(names, mode, work, openLegacy)

export const transferHistory = <R>(mode: 'read' | 'write', work: (tx: HistoryTx) => Promise<R>) =>
  history(['folders', 'sessions', 'sessionSummaries', 'files', 'diaries'], mode, work)

const openLegacy = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    async upgrade(db, oldVersion, _newVersion, tx) {
      const diaries = db.createObjectStore('diaries', { keyPath: ['folderId', 'sessionId', 'day'] })
      diaries.createIndex('folderId', 'folderId')
      diaries.createIndex('folderSession', ['folderId', 'sessionId'])
      if (oldVersion >= 14) {
        return
      }
      type StoreName =
        | 'folders' | 'sessions' | 'sessionSummaries' | 'files' | 'sessionsStaging'
        | 'filesStaging' | 'requestJournals' | 'requestPayloads' | 'favorites' | 'favoriteSnapshots'
      const read = async <T>(name: StoreName): Promise<T[]> =>
        db.objectStoreNames.contains(name)
          ? await tx.objectStore(name).getAll() as T[]
          : []
      // 主键变更必须重建存储；先把旧记录（包括 Blob）全部读出，再在同一事务中写回。
      const [
        sessions, summaries, files, stagingSessions, stagingFiles, journals, payloads,
        favoriteItems, favoriteSnapshots,
      ] = await Promise.all([
        read<LegacySession>('sessions'),
        read<LegacySummary>('sessionSummaries'),
        read<LegacyFile>('files'),
        read<LegacySession>('sessionsStaging'),
        read<LegacyFile>('filesStaging'),
        read<LegacyJournal>('requestJournals'),
        read<LegacyPayload>('requestPayloads'),
        read<LegacyFavorite>('favorites'),
        read<LegacyFavoriteSnapshot>('favoriteSnapshots'),
      ])
      for (const name of [
        'sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging',
        'requestJournals', 'requestPayloads',
      ] as const) {
        if (db.objectStoreNames.contains(name)) {
          db.deleteObjectStore(name)
        }
      }

      const sessionStore = db.createObjectStore('sessions', { keyPath: ['folderId', 'id'] })
      sessionStore.createIndex('folderId', 'folderId')
      const summaryStore = db.createObjectStore('sessionSummaries', { keyPath: ['folderId', 'id'] })
      summaryStore.createIndex('folderId', 'folderId')
      summaryStore.createIndex('fileIds', 'fileIds', { multiEntry: true })
      const fileStore = db.createObjectStore('files', { keyPath: ['folderId', 'id'] })
      fileStore.createIndex('folderId', 'folderId')
      const stagingSessionStore = db.createObjectStore('sessionsStaging', { keyPath: ['folderId', 'id'] })
      stagingSessionStore.createIndex('folderId', 'folderId')
      const stagingFileStore = db.createObjectStore('filesStaging', { keyPath: ['folderId', 'id'] })
      stagingFileStore.createIndex('folderId', 'folderId')
      const journalStore = db.createObjectStore('requestJournals', { keyPath: ['folderId', 'id'] })
      journalStore.createIndex('folderId', 'folderId')
      journalStore.createIndex('sessionId', 'sessionId')
      journalStore.createIndex('folderSession', ['folderId', 'sessionId'])
      const payloadStore = db.createObjectStore('requestPayloads', { keyPath: ['folderId', 'id'] })
      payloadStore.createIndex('folderId', 'folderId')
      payloadStore.createIndex('sessionId', 'sessionId')
      payloadStore.createIndex('journalId', 'journalId')
      payloadStore.createIndex('folderSession', ['folderId', 'sessionId'])
      payloadStore.createIndex('folderJournal', ['folderId', 'journalId'])

      const folderStore = db.objectStoreNames.contains('folders')
        ? tx.objectStore('folders')
        : db.createObjectStore('folders', { keyPath: 'id' })
      const now = Date.now()
      if (!(await folderStore.get(DEFAULT_FOLDER_ID))) {
        await folderStore.put({
          id: DEFAULT_FOLDER_ID,
          name: DEFAULT_FOLDER_NAME,
          createdAt: now,
          updatedAt: now,
        })
      }
      for (const session of sessions) {
        await sessionStore.put({ ...session, folderId: session.folderId ?? DEFAULT_FOLDER_ID })
      }
      for (const summary of summaries) {
        await summaryStore.put({ ...summary, folderId: summary.folderId ?? DEFAULT_FOLDER_ID })
      }
      for (const file of files) {
        await fileStore.put({ ...file, folderId: file.folderId ?? DEFAULT_FOLDER_ID })
      }
      for (const session of stagingSessions) {
        await stagingSessionStore.put({ ...session, folderId: session.folderId ?? DEFAULT_FOLDER_ID })
      }
      for (const file of stagingFiles) {
        await stagingFileStore.put({ ...file, folderId: file.folderId ?? DEFAULT_FOLDER_ID })
      }
      for (const journal of journals) {
        await journalStore.put({ ...journal, folderId: journal.folderId ?? DEFAULT_FOLDER_ID })
      }
      for (const payload of payloads) {
        await payloadStore.put({ ...payload, folderId: payload.folderId ?? DEFAULT_FOLDER_ID })
      }

      const favoriteStore = db.objectStoreNames.contains('favorites')
        ? tx.objectStore('favorites')
        : db.createObjectStore('favorites', { keyPath: 'id' })
      const snapshotStore = db.objectStoreNames.contains('favoriteSnapshots')
        ? tx.objectStore('favoriteSnapshots')
        : db.createObjectStore('favoriteSnapshots', { keyPath: 'id' })
      await Promise.all([favoriteStore.clear(), snapshotStore.clear()])
      for (const summary of favoriteItems) {
        const id = favoriteId(DEFAULT_FOLDER_ID, summary.sessionId, summary.messageId)
        await favoriteStore.put({ ...summary, id, sourceFolderId: DEFAULT_FOLDER_ID })
      }
      for (const snapshot of favoriteSnapshots) {
        const id = favoriteId(DEFAULT_FOLDER_ID, snapshot.session.id, snapshot.messageId)
        await snapshotStore.put({
          ...snapshot,
          id,
          session: { ...snapshot.session, folderId: DEFAULT_FOLDER_ID },
        })
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

/** Inspect primary keys together. Avoid reading the full transcript or attachments on healthy startup. */
export const inspectHistory = async () => {
  return history(['folders', 'sessions', 'sessionSummaries', 'favorites', 'favoriteSnapshots'], 'read', async tx => {
    const [folders, bodies, summaries, favorites, snapshots] = await Promise.all([
      tx.objectStore('folders').getAll(),
      tx.objectStore('sessions').getAllKeys(),
      tx.objectStore('sessionSummaries').getAllKeys(),
      tx.objectStore('favorites').getAllKeys(),
      tx.objectStore('favoriteSnapshots').getAllKeys(),
    ])
    const known = new Set(folders.map(folder => folder.id))
    const missing = new Set<string>()
    for (const [folderId] of [...bodies, ...summaries]) {
      if (!known.has(folderId)) { missing.add(folderId) }
    }
    // getAllKeys returns the same primary-key ordering for each pair of stores.
    const inconsistent = missing.size > 0 || !known.has(DEFAULT_FOLDER_ID) ||
      bodies.length !== summaries.length || bodies.some(([folderId, id], index) =>
        folderId !== summaries[index][0] || id !== summaries[index][1]) ||
      favorites.length !== snapshots.length || favorites.some((id, index) => id !== snapshots[index])
    return {
      folders: folders.sort((a, b) => a.createdAt - b.createdAt),
      missing, inconsistent, empty: !bodies.length && !summaries.length && !favorites.length && !snapshots.length,
    }
  })
}

export const loadFolder = async (id: string): Promise<ChatFolder | undefined> =>
  history(['folders'], 'read', tx => tx.objectStore('folders').get(id))

export const saveFolder = async (folder: ChatFolder): Promise<void> => {
  await history(['folders'], 'write', tx => tx.objectStore('folders').put(folder))
}

export const addRecoveredFolder = async (folder: ChatFolder): Promise<void> => {
  await history(['folders'], 'write', tx => tx.objectStore('folders').add(folder))
}

export const renameFolder = async (id: string, name: string): Promise<void> => {
  return history(['folders'], 'write', async tx => {
    const folders = tx.objectStore('folders')
    const folder = await folders.get(id)
    if (folder) {
      await folders.put({ ...folder, name, updatedAt: Date.now() })
    }
  })
}

/** 只删除目标文件夹及其会话数据；全局收藏和收藏快照保留。默认文件夹由上层禁止删除。 */
export const deleteFolder = async (folderId: string): Promise<void> => {
  if (folderId === DEFAULT_FOLDER_ID) { throw new Error('Cannot delete default folder') }
  return history([
    'folders', 'sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging',
    'requestJournals', 'requestPayloads', 'diaries',
  ], 'protect', async tx => {
    const remove = async (name: 'sessions' | 'sessionSummaries' | 'files' | 'sessionsStaging' | 'filesStaging' | 'requestJournals' | 'requestPayloads' | 'diaries') => {
      const store = tx.objectStore(name)
      for (const key of await store.index('folderId').getAllKeys(folderId)) {
        await store.delete(key)
      }
    }
    for (const name of [
      'sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging',
      'requestJournals', 'requestPayloads', 'diaries',
    ] as const) {
      await remove(name)
    }
    await tx.objectStore('folders').delete(folderId)
  })
}

export const loadSessionSummaries = async (folderId: string): Promise<SessionSummary[]> => {
  return history(['sessionSummaries', 'sessions'], 'read', async tx => {
    // The browser adapter uses the primary key even if the secondary index is incomplete.
    const bodies = tx.objectStore('sessions')
    const [rows, keys] = await Promise.all([tx.objectStore('sessionSummaries').getAll(folderId), bodies.getAllKeys(folderId)])
    // A stale summary without a body must not prevent export of the other sessions.
    const present = new Set(keys.map(key => key[1]))
    const summaries = rows.filter(row => present.has(row.id)).map(toSessionSummary)
    const listed = new Set(rows.map(row => row.id))
    for (const key of keys) {
      if (listed.has(key[1])) { continue }
      const body = await bodies.get(key)
      if (body && Array.isArray(body.messages)) { summaries.push(toSessionSummary(body)) }
    }
    return summaries
  })
}

export const loadSessionsWithFiles = async (folderId: string): Promise<SessionSummary[]> =>
  (await history(['sessionSummaries'], 'read', tx => tx.objectStore('sessionSummaries').index('folderId').getAll(folderId)))
    .filter((session) => session.fileIds.length > 0)
    .map(toSessionSummary)

export const loadSession = async (folderId: string, id: string): Promise<Session | undefined> =>
  history(['sessions'], 'read', tx => tx.objectStore('sessions').get([folderId, id]))

export const loadDiaries = async (folderId: string, sessionId?: string): Promise<DiaryEntry[]> => {
  return history(['diaries'], 'read', async tx => {
    return sessionId
      ? tx.objectStore('diaries').index('folderSession').getAll([folderId, sessionId])
      : tx.objectStore('diaries').index('folderId').getAll(folderId)
  })
}

export const saveDiary = async (entry: DiaryEntry): Promise<boolean> => {
  return history(['diaries', 'sessions'], 'write', async tx => {
    const { folderId, sessionId, day } = entry
    const store = tx.objectStore('diaries')
    const [session, existing] = await Promise.all([
      tx.objectStore('sessions').get([folderId, sessionId]),
      store.get([folderId, sessionId, day]),
    ])
    const added = !existing && !!session?.messages.some((message) => message.id === entry.anchorMessageId)
    if (added) {
      await store.add(entry)
    }
    return added
  })
}

export const saveSession = async (
  session: Session,
  files: Omit<StoredFile, 'folderId'>[] = [],
): Promise<void> => {
  const summary = storedSummary(session)
  return history(['sessions', 'sessionSummaries', 'files'], 'write', async tx => {
    for (const file of files) {
      await tx.objectStore('files').put({ ...file, folderId: session.folderId })
    }
    await tx.objectStore('sessions').put(session)
    await tx.objectStore('sessionSummaries').put(summary)
  })
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (folderId: string, id: string, title: string): Promise<void> => {
  return history(['sessions', 'sessionSummaries'], 'write', async tx => {
    const sessions = tx.objectStore('sessions')
    const session = await sessions.get([folderId, id])
    if (session) {
      session.title = title
      await sessions.put(session)
      await tx.objectStore('sessionSummaries').put(storedSummary(session))
    }
  })
}

// When a summary is missing, its attachment references cannot be trusted.
// Keep possible orphans until the index is complete again.
const releaseOriginals = async (tx: HistoryTx, folderId: string, ids: string[]) => {
  if (!ids.length) { return }
  const remaining = await tx.objectStore('sessionSummaries').getAll(folderId)
  const bodies = await tx.objectStore('sessions').getAllKeys(folderId)
  const known = new Set(remaining.map(row => row.id))
  if (bodies.some(([, id]) => !known.has(id))) { return }
  const referenced = new Set(remaining.flatMap(item => item.fileIds))
  for (const id of ids) {
    if (!referenced.has(id)) { await tx.objectStore('files').delete([folderId, id]) }
  }
}

/** 删除目标会话和请求记录，仅清理该文件夹内已无会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (folderId: string, sessionId: string): Promise<void> => {
  return history(['sessions', 'sessionSummaries', 'files', 'requestJournals', 'requestPayloads', 'diaries'], 'protect', async tx => {
    const summaries = tx.objectStore('sessionSummaries')
    const summary = await summaries.get([folderId, sessionId])
    await tx.objectStore('sessions').delete([folderId, sessionId])
    await summaries.delete([folderId, sessionId])
    const diaries = tx.objectStore('diaries')
    for (const key of await diaries.index('folderSession').getAllKeys([folderId, sessionId])) {
      await diaries.delete(key)
    }
    for (const id of await tx.objectStore('requestJournals').index('folderSession').getAllKeys([folderId, sessionId])) {
      await tx.objectStore('requestJournals').delete(id)
    }
    for (const id of await tx.objectStore('requestPayloads').index('folderSession').getAllKeys([folderId, sessionId])) {
      await tx.objectStore('requestPayloads').delete(id)
    }
    await releaseOriginals(tx, folderId, summary?.fileIds ?? [])
  })
}

/**
 * 将会话（含附件原件与请求留档）原子移动到目标文件夹，清除旧文件夹的 RCC 快照，
 * 并清理原文件夹内不再被其他会话引用的本地附件原件。若目标文件夹已有同名 sessionId 则改用 fallbackSessionId。
 */
export const moveSession = async (
  fromFolderId: string,
  toFolderId: string,
  sessionId: string,
  fallbackSessionId: string,
): Promise<string | null> => {
  if (fromFolderId === toFolderId) {
    return sessionId
  }
  return history(['folders', 'sessions', 'sessionSummaries', 'files', 'requestJournals', 'requestPayloads', 'diaries'], 'protect', async tx => {
    if (!await tx.objectStore('folders').getKey(toFolderId)) { return null }
    const sessions = tx.objectStore('sessions')
    const summaries = tx.objectStore('sessionSummaries')
    const files = tx.objectStore('files')
    const journals = tx.objectStore('requestJournals')
    const payloads = tx.objectStore('requestPayloads')
    const diaries = tx.objectStore('diaries')

    const session = await sessions.get([fromFolderId, sessionId])
    if (!session) {
      return null
    }
    const collision = await sessions.get([toFolderId, sessionId])
    const nextId = collision ? fallbackSessionId : sessionId
    const movedSession: Session = { ...session, id: nextId, folderId: toFolderId }
    delete movedSession.rccSnapshot
    const movedSummary = storedSummary(movedSession)

    for (const fileId of movedSummary.fileIds) {
      const existing = await files.get([fromFolderId, fileId])
      if (existing) {
        // A matching file ID in an independently imported folder can refer to
        // different bytes. Abort the move rather than overwrite another original.
        await files.add({ ...existing, folderId: toFolderId })
      }
    }

    const journalMap = new Map<string, string>()
    const sessionJournals = await journals.index('folderSession').getAll([fromFolderId, sessionId])
    for (const journal of sessionJournals) {
      const nextJournalId = nextId === sessionId
        ? journal.id
        : requestJournalId(nextId, journal.messageId)
      journalMap.set(journal.id, nextJournalId)
      await journals.add({ ...journal, id: nextJournalId, sessionId: nextId, folderId: toFolderId })
      await journals.delete([fromFolderId, journal.id])
    }

    const sessionPayloads = await payloads.index('folderSession').getAll([fromFolderId, sessionId])
    for (const payload of sessionPayloads) {
      const nextJournalId = journalMap.get(payload.journalId) ?? payload.journalId
      await payloads.add({
        ...payload,
        sessionId: nextId,
        journalId: nextJournalId,
        folderId: toFolderId,
      })
      await payloads.delete([fromFolderId, payload.id])
    }

    await sessions.add(movedSession)
    await summaries.add(movedSummary)
    await sessions.delete([fromFolderId, sessionId])
    await summaries.delete([fromFolderId, sessionId])
    for (const entry of await diaries.index('folderSession').getAll([fromFolderId, sessionId])) {
      await diaries.add({ ...entry, folderId: toFolderId, sessionId: nextId })
      await diaries.delete([fromFolderId, sessionId, entry.day])
    }

    await releaseOriginals(tx, fromFolderId, movedSummary.fileIds)
    return nextId
  })
}

const putFiles = async (
  store: 'files' | 'filesStaging',
  folderId: string,
  files: Omit<StoredFile, 'folderId'>[],
) => {
  return history([store], 'write', async tx => {
    for (const file of files) {
      await tx.objectStore(store).put({ ...file, folderId })
    }
  })
}

export const saveFiles = (folderId: string, files: Omit<StoredFile, 'folderId'>[]): Promise<void> =>
  putFiles('files', folderId, files)

export const loadFile = async (folderId: string, id: string): Promise<Blob | undefined> =>
  (await history(['files'], 'read', tx => tx.objectStore('files').get([folderId, id])))?.blob

export const loadFileRange = async (folderId: string, id: string, size: number, start: number, end: number) => {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > size) {
    throw Error('Invalid attachment range')
  }
  if (hasNativeHistory()) {
    return history(['files'], 'read', () => readFileSlice(folderId, id, size, start, end))
  }
  const blob = await loadFile(folderId, id)
  if (!blob || blob.size !== size) { throw Error('Missing attachment') }
  return new Uint8Array(await blob.slice(start, end).arrayBuffer())
}

export const loadFavorites = async (): Promise<FavoriteSummary[]> => {
  return history(['favorites', 'favoriteSnapshots'], 'read', async tx => {
    const snapshots = tx.objectStore('favoriteSnapshots')
    const [items, keys] = await Promise.all([tx.objectStore('favorites').getAll(), snapshots.getAllKeys()])
    const listed = new Set(items.map(item => item.id))
    for (const key of keys) {
      if (listed.has(key)) { continue }
      const snapshot = await snapshots.get(key)
      if (!snapshot) { continue }
      try {
        const { session, messageId, likedText, savedAt, requestCapture } = snapshot
        const { summary } = createFavoriteSnapshot(session, messageId, likedText, savedAt)
        if (summary.id === key) {
          items.push({ ...summary, requestCaptureState: requestCapture?.state, requestCount: requestCapture?.requests.length })
        }
      } catch {
        // The startup warning remains visible. One damaged snapshot must not hide the other favorites.
      }
    }
    return items
  })
}

export const loadFavoriteSnapshot = async (id: string): Promise<FavoriteSnapshot | undefined> =>
  history(['favoriteSnapshots'], 'read', tx => tx.objectStore('favoriteSnapshots').get(id))

export const loadRequestPayload = (folderId: string, id: string) =>
  history(['requestPayloads'], 'read', tx => tx.objectStore('requestPayloads').get([folderId, id]))

export const loadRequestJournal = async (folderId: string, id: string): Promise<RequestJournal | undefined> =>
  history(['requestJournals'], 'read', tx => tx.objectStore('requestJournals').get([folderId, id]))

export const saveRequestJournal = async (folderId: string, journal: RequestJournal): Promise<void> => {
  await history(['requestJournals'], 'write', tx => tx.objectStore('requestJournals').put({ ...journal, folderId }))
}

export const saveCapturedRequest = async (
  folderId: string,
  journal: RequestJournal,
  payload: RequestPayload,
): Promise<void> => {
  return history(['requestJournals', 'requestPayloads'], 'write', async tx => {
    await tx.objectStore('requestJournals').put({ ...journal, folderId })
    await tx.objectStore('requestPayloads').put({ ...payload, folderId })
  })
}

export const deleteRequestJournal = async (folderId: string, id: string): Promise<void> => {
  return history(['requestJournals', 'requestPayloads'], 'write', async tx => {
    await tx.objectStore('requestJournals').delete([folderId, id])
    for (const key of await tx.objectStore('requestPayloads').index('folderJournal').getAllKeys([folderId, id])) {
      await tx.objectStore('requestPayloads').delete(key)
    }
  })
}

/** Save evidence and available attachment originals atomically; folder deletion never clears these stores. */
export const saveFavorite = async (summary: FavoriteSummary, snapshot: FavoriteSnapshot): Promise<FavoriteSummary> => {
  return history(['files', 'favorites', 'favoriteSnapshots', 'requestJournals', 'requestPayloads'], 'write', async tx => {
    const folderId = summary.sourceFolderId
    let savedSummary = summary
    const ids = new Set(snapshot.session.messages.flatMap(message =>
      (message.files ?? []).map(file => file.id)))
    const files: FavoriteSnapshot['files'] = []
    const missing: string[] = []
    for (const id of ids) {
      const file = await tx.objectStore('files').get([folderId, id])
      if (file) { files.push({ id: file.id, blob: file.blob }) } else { missing.push(id) }
    }
    const journal = await tx.objectStore('requestJournals').get([
      folderId, requestJournalId(summary.sessionId, summary.messageId),
    ])
    const answer = snapshot.session.messages.find(message => message.id === summary.messageId)
    const expected = answer?.role === 'assistant' ? answer.requestCapture : undefined
    const matches = journal?.runId === expected?.runId && !!expected
    const requests: NonNullable<FavoriteSnapshot['requestCapture']>['requests'] = []
    for (const entry of matches ? journal?.requests ?? [] : []) {
      const payload = await tx.objectStore('requestPayloads').get([folderId, entry.id])
      requests.push({ ...entry, ...(payload ? { payload: {
        encoding: payload.encoding, body: payload.body, characters: payload.characters,
      } } : {}) })
    }
    const state = !expected ? 'unavailable' : matches && expected.state === 'complete' && journal?.state === 'complete' && requests.length > 0 &&
      requests.every(entry => entry.payload && entry.payloadAvailable) ? 'complete' : 'partial'
    savedSummary = { ...summary, requestCaptureState: state, requestCount: requests.length }
    await tx.objectStore('favorites').put(savedSummary)
    await tx.objectStore('favoriteSnapshots').put({
      ...snapshot, version: 2, files, missingFileIds: missing, requestCapture: { state, requests },
    })
    return savedSummary
  })
}

export const deleteFavorite = async (id: string): Promise<void> => {
  return history(['favorites', 'favoriteSnapshots'], 'protect', async tx => {
    await tx.objectStore('favorites').delete(id)
    await tx.objectStore('favoriteSnapshots').delete(id)
  })
}

/** 清空目标文件夹的导入暂存，不影响其他文件夹。 */
export const clearStaging = async (folderId: string): Promise<void> => {
  return history(['sessionsStaging', 'filesStaging'], 'write', async tx => {
    const clear = async (name: 'sessionsStaging' | 'filesStaging') => {
      const store = tx.objectStore(name)
      for (const key of await store.index('folderId').getAllKeys(folderId)) {
        await store.delete(key)
      }
    }
    await clear('sessionsStaging')
    await clear('filesStaging')
  })
}

export const addStagingSession = async (session: Session): Promise<void> => {
  await history(['sessionsStaging'], 'write', tx => tx.objectStore('sessionsStaging').add(session))
}

export const saveStagingFiles = (
  folderId: string,
  files: Omit<StoredFile, 'folderId'>[],
): Promise<void> => putFiles('filesStaging', folderId, files)

/** 附件位于会话 JSON 之后；全部读完后回填具体 MIME，保留归档给出的 isImage 标识。 */
export const updateStagingFileTypes = async (
  folderId: string,
  types: ReadonlyMap<string, string>,
): Promise<void> => {
  return history(['sessionsStaging'], 'write', async tx => {
    const staging = tx.objectStore('sessionsStaging')
    for (const key of await staging.index('folderId').getAllKeys(folderId)) {
      const session = await staging.get(key)
      if (!session) { throw new Error('Missing staged session') }
      let changed = false
      for (const message of session.messages) {
        for (const file of message.files ?? []) {
          const type = types.get(file.id) ?? ''
          if (file.mimeType !== type) {
            file.mimeType = type
            changed = true
          }
        }
      }
      if (changed) { await staging.put(session) }
    }
  })
}

/**
 * 提交目标文件夹的暂存内容。追加时跳过已存在的键，替换时一并清理旧会话及其相关数据。
 * 按主键逐条复制，事务失败时整体回滚，其他文件夹的数据不变。
 */
export const commitStaging = async (folderId: string, mode: 'replace' | 'append' | 'clear' = 'replace'): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  return history(['sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging', 'requestJournals', 'requestPayloads', 'diaries'], mode === 'append' ? 'write' : 'protect', async tx => {
    const remove = async (name: 'sessions' | 'sessionSummaries' | 'files' | 'requestJournals' | 'requestPayloads') => {
      const store = tx.objectStore(name)
      for (const key of await store.index('folderId').getAllKeys(folderId)) {
        await store.delete(key)
      }
    }
    const move = async (from: 'sessionsStaging' | 'filesStaging', to: 'sessions' | 'files') => {
      const target = tx.objectStore(to)
      const source = tx.objectStore(from)
      for (const key of await source.index('folderId').getAllKeys(folderId)) {
        if (mode === 'append' && await target.getKey(key) !== undefined) {
          await source.delete(key)
          continue
        }
        const value = await source.get(key)
        if (!value) { throw new Error('Missing staged record') }
        await target.put(value)
        if (to === 'sessions') {
          const summary = storedSummary(value as Session)
          await tx.objectStore('sessionSummaries').put(summary)
          summaries.push(toSessionSummary(summary))
        }
        await source.delete(key)
      }
    }
    if (mode !== 'append') {
      const staged = await tx.objectStore('sessionsStaging').getAllKeys(folderId)
      if (mode === 'clear' ? staged.length > 0 : staged.length === 0) {
        throw new Error('Unexpected staged history size')
      }
      for (const table of ['sessions', 'sessionSummaries', 'files', 'requestJournals', 'requestPayloads'] as const) {
        await remove(table)
      }
    }
    await move('sessionsStaging', 'sessions')
    await move('filesStaging', 'files')
    if (mode !== 'append') {
      const kept = new Set(summaries.map(({ id }) => id))
      const diaries = tx.objectStore('diaries')
      for (const key of await diaries.index('folderId').getAllKeys(folderId)) {
        if (!kept.has(key[1])) {
          await diaries.delete(key)
        }
      }
    }
    return summaries
  })
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
