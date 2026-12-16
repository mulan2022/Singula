// Runs in a dedicated local WebView without importing the app or its database migrations.
window.scanSingula = async (exportText) => {
  const report = { counts: {}, errors: [], exported: 0 }
  const issue = (stage, error) => {
    const label = stage + '/' + (error?.name || 'Error')
    if (!report.errors.includes(label)) {
      report.errors.push(label)
    }
  }
  const write = (source, record) => {
    if (!exportText) {
      return
    }
    const line = JSON.stringify({ source, record }) + '\n'
    if (!RecoveryBridge.write(line)) {
      throw new Error('write')
    }
    report.exported++
  }
  const request = (operation) =>
    new Promise((resolve, reject) => {
      operation.onsuccess = () => resolve(operation.result)
      operation.onerror = () => reject(operation.error)
    })
  const openExisting = () =>
    new Promise((resolve, reject) => {
      // Never supply a schema version. Abort even a first creation if the catalog changed.
      const open = indexedDB.open('chat-demo')
      open.onupgradeneeded = () => open.transaction.abort()
      open.onerror = () => reject(open.error)
      open.onblocked = () => reject(new DOMException('Database busy', 'BlockedError'))
      open.onsuccess = () => resolve(open.result)
    })
  const sessionText = (session) => ({
    folderId: session.folderId,
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    rootMessageId: session.rootMessageId,
    messages: session.messages.map((message) => ({
      id: message.id,
      role: message.role,
      createdAt: message.createdAt,
      parentId: message.parentId,
      selectedChildId: message.selectedChildId,
      content:
        message.role === 'user'
          ? message.content
          : (message.blocks || [])
              .filter((block) => block.type === 'text')
              .map((block) => block.text)
              .join('\n'),
    })),
  })

  let db
  try {
    const memoryIds = new Set()
    const withDigests = new Set()
    let memoryFiles = 0
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (
          key !== 'chat-demo:chat-memory' &&
          !/^chat-demo:folder:[^:]+:chat-demo:chat-memory$/.test(key)
        ) {
          continue
        }
        try {
          const memory = JSON.parse(localStorage.getItem(key))
          if (!memory || typeof memory !== 'object') {
            continue
          }
          memoryFiles++
          for (const [id, checkpoint] of Object.entries(memory.checkpoints || {})) {
            memoryIds.add(id)
            if (typeof checkpoint?.digest === 'string' && checkpoint.digest.trim()) withDigests.add(id)
          }
          if (exportText) {
            const { pinned, sections, observations, entities, checkpoints } = memory
            write('memory', { key, pinned, sections, observations, entities, checkpoints })
          }
        } catch (error) {
          if (error.message === 'write') {
            throw error
          }
          issue('memory', error)
        }
      }
      report.memoryFiles = memoryFiles
      report.memoryIds = memoryIds.size
      report.digestIds = withDigests.size
      // Internal bridge only. Never print the identifiers in the on-screen report.
      if (!exportText) report.compareIds = Array.from(memoryIds).filter(id => /^[a-zA-Z0-9_-]{12,80}$/.test(id)).slice(0, 200)
    } catch (error) {
      if (error.message === 'write') {
        throw error
      }
      issue('localStorage', error)
    }
    if (typeof indexedDB.databases === 'function') {
      const databases = await indexedDB.databases()
      report.databases = databases.length
      if (!databases.some((item) => item.name === 'chat-demo')) {
        report.absent = true
        return
      }
    }
    db = await openExisting()
    report.version = db.version
    const stores = Array.from(db.objectStoreNames)
    const store = (name) => db.transaction(name, 'readonly').objectStore(name)
    for (const name of stores) {
      try {
        report.counts[name] = await request(store(name).count())
      } catch (error) {
        issue(name, error)
      }
    }
    const keys = async (name) => {
      if (!stores.includes(name)) {
        return null
      }
      try {
        return await request(store(name).getAllKeys())
      } catch (error) {
        issue(name, error)
        return null
      }
    }
    const sessions = await keys('sessions')
    const summaries = await keys('sessionSummaries')
    const folders = await keys('folders')
    if (folders?.includes('default')) {
      try {
        const folder = await request(store('folders').get('default'))
        if (Number.isSafeInteger(folder?.createdAt) && folder.createdAt > 0) {
          report.defaultCreatedAt = folder.createdAt
        }
      } catch (error) {
        issue('default-folder', error)
      }
    }
    if (sessions) {
      report.readable = 0
      report.messages = 0
    }
    if (sessions && summaries) {
      const visible = new Set(summaries.map((key) => JSON.stringify(key)))
      report.missingSummaries = sessions.filter((key) => !visible.has(JSON.stringify(key))).length
    }
    if (folders && sessions) {
      const folderIds = new Set(folders)
      report.orphans = sessions.filter((key) => Array.isArray(key) && !folderIds.has(key[0])).length
    }
    for (const name of ['sessions', 'sessionsStaging', 'favoriteSnapshots', 'diaries', 'folders']) {
      if (!exportText && name !== 'sessions') {
        continue
      }
      const ids = name === 'sessions' ? sessions : await keys(name)
      for (const key of ids || []) {
        try {
          const row = await request(store(name).get(key))
          if (name === 'diaries') {
            const { folderId, sessionId, day, title, text } = row
            write(name, { folderId, sessionId, day, title, text })
          } else if (name === 'folders') {
            write(name, { id: row.id, name: row.name })
          } else {
            const session = name === 'favoriteSnapshots' ? row.session : row
            if (!Array.isArray(session?.messages)) {
              throw new TypeError('messages')
            }
            if (name === 'sessions') {
              report.readable++
              report.messages += session.messages.length
            }
            if (exportText) {
              write(name, sessionText(session))
            }
          }
        } catch (error) {
          if (error.message === 'write') {
            throw error
          }
          issue(name + '-row', error)
        }
      }
    }
  } catch (error) {
    if (error.message === 'write') {
      report.writeFailed = true
    } else {
      issue('database', error)
    }
  } finally {
    db?.close()
    RecoveryBridge.complete(JSON.stringify(report))
  }
}
