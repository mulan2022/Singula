import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeTimeline, parseTools } from '../../src/services/code/sessionTimeline.ts'
import { SessionRecovery } from '../../src/services/code/sessionRecovery.ts'

let counter = 0
const merge = (rows, entries, tools = []) => mergeTimeline(rows, entries, parseTools(tools),
  () => 'new-' + ++counter, t => t.tool + ':' + t.state)
const turn = n => [
  { id: 'q' + n, role: 'user', text: '继续' },
  { id: 'a' + n, role: 'assistant', text: '回答' + n },
]
const legacy = items => items.map(({ role, text }) => ({ role, text }))

for (const old of [false, true]) {
  test('two repeated prompts survive reconnect and an identical snapshot, legacy=' + old, () => {
    const wire = rows => old ? legacy(rows) : rows
    const current = merge([], wire(turn(1)))
    const snapshot = wire([...turn(1), ...turn(2)])
    const next = merge(current, snapshot)
    assert.deepEqual(next.map(e => e.text), ['继续', '回答1', '继续', '回答2'])
    assert.deepEqual(merge(next, snapshot), next)
  })
}

test('a missing identical turn cannot overwrite another, even with a rolling snapshot', () => {
  const incoming = [...turn(1), ...turn(2), ...turn(3)].map(e => ({ ...e, text: '同样内容' }))
  const local = merge([], [...incoming.slice(0, 2), ...incoming.slice(4)])
  assert.deepEqual(merge(local, incoming.slice(1)).map(e => e.entryId), incoming.map(e => e.id))
})

test('reconnected tool cards keep their position, details and final status during streaming', () => {
  const tools = [{ id: 't1', parent: 'a1', tool: 'read', callId: '1', afterText: 1, state: 'running' }]
  const local = merge([], [turn(1)[0], { ...turn(1)[1], text: '回' }], tools)
  local[2].detail = { output: 'cached' }
  const result = merge(local, [...turn(1), ...turn(2)], [{ ...tools[0], state: 'done' }])
  assert.deepEqual(result.map(e => e.entryId), ['q1', 'a1', 't1', 'q2', 'a2'])
  assert.equal(result[1].text, '回答1')
  assert.equal(result[2].toolState, 'done')
  assert.equal(result[2].detail.output, 'cached')
  assert.equal(result[2].afterText, 1)
})

test('old snapshots and duplicate events cannot rewind a different session or close a gap', () => {
  const state = new SessionRecovery()
  assert.ok(state.observe('a', 1))
  assert.ok(state.observe('b', 1))
  assert.ok(state.observe('a', 3))
  assert.equal(state.confirmed('a'), undefined)
  assert.equal(state.confirmed('b'), 1)
  assert.equal(state.observe('a', 3), false)
  assert.equal(state.snapshot('a', 2), false)
  assert.equal(state.confirmed('a'), undefined)
  assert.ok(state.snapshot('a', 3))
  assert.equal(state.confirmed('a'), 3)
  state.forget('a')
  assert.equal(state.confirmed('a'), undefined)
})
