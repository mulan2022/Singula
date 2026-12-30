import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const folder = 'first'
const sessions = new Map()
for (let i = 0; i < 60; i++) {
  const id = 'row-' + i
  sessions.set(id, {
    id, folderId: folder, title: id, updatedAt: 100 - i,
    messages: Array.from({ length: 13 }, (_, index) => ({
      role: 'user', id: id + '-' + index, createdAt: 1,
      content: i === 0 && index === 0 ? 'violet comet' : 'turn ' + i + ' ' + index,
    })),
  })
}
const summaries = () => [...sessions.values()].map(({ messages, ...row }) => row)
let scans = 0
let reads = 0
globalThis.turnTest = {
  summaries() { scans++; return summaries() },
  load(folderId, id) {
    reads++
    const session = sessions.get(id)
    if (session?.folderId === folderId) return structuredClone(session)
  },
}
const mocks = {
  './db.js': 'export const loadSessionSummaries = turnTest.summaries, loadSession = turnTest.load',
  './reply.js': 'export const getReplyText = () => ""',
}
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.endsWith('/chat/recall.ts')) {
      if (mocks[name]) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mocks[name]) }
      if (name === './branches.js') return next('./branches.ts', context)
    }
    return next(name, context)
  },
})
const { createTurnRecall, loadRecallSessions, buildRecentRecall, findRccPatch, canRankPatch } =
  await import('../../src/services/chat/recall.ts')
const before = await loadRecallSessions(folder, 'current')
const snapshot = { capturedAt: 200, recent: buildRecentRecall(before) }
const ids = new Set(snapshot.recent.map(row => row.id))
const patch = rows => findRccPatch(rows, snapshot, 'violet comet', new Set())
const previous = patch(await loadRecallSessions(folder, 'current', ids.size, ids))
assert.equal(previous, 'violet comet')
const oldCounts = { scans, reads }
scans = reads = 0
const turn = () => createTurnRecall(folder, 'current', [
  { id: 'other', folderId: 'other', updatedAt: 110 },
  { id: 'current', folderId: folder, updatedAt: 109 },
  ...summaries(),
])
const load = turn()
assert.deepEqual(await load(), before)
assert.equal(patch(await load(ids)), previous)
assert.deepEqual({ scans, reads }, { scans: 0, reads: 40 })
console.log('PASS same snapshot and patch, first turn reads', oldCounts, '->', { scans, reads })
assert.equal(canRankPatch('好'), false)
assert.equal(canRankPatch('violet comet'), true)
sessions.get('row-0').folderId = 'second'
assert.equal(patch(await turn()(ids)), undefined)
assert.equal(scans, 0)
console.log('PASS next turn excludes a moved conversation and needs no summary scan')
