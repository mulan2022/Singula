import assert from 'node:assert/strict'
import { checkSandbox, currentSandboxTool, runSandbox } from '../../src/services/chat/sandbox.ts'

const data = Uint8Array.from({ length: 100003 }, (_, i) => i % 256)
const controller = new AbortController()
const ctx = {
  folderId: 'folder', sessionId: 'chat', signal: controller.signal,
  messages: [{ files: [{ id: 'one', size: data.length }] }],
  load: async (id) => { assert.equal(id, 'one'); return new Blob([data]) },
}
let chunks, output, status, calls = 0, finishes = 0
const bridge = {
  state: key => key === 'token' ? 'on' : 'missing',
  begin(key, folder, session, bytes) {
    assert.equal(folder, 'folder')
    assert.equal(key, 'token')
    assert.equal(bytes, session ? data.length : 12)
    calls++
    chunks = []
    return 'job'
  },
  append(key, id, payload) {
    assert(payload.length <= 65536)
    chunks.push(Buffer.from(payload, 'base64'))
    return true
  },
  run() {
    output = Buffer.concat(chunks).reverse()
    return true
  },
  poll() {
    return status === 'running' ? '' : JSON.stringify({ status, bytes: output.length, output: 'done' })
  },
  read() {
    const block = output.subarray(0, 49152)
    output = output.subarray(block.length)
    return block.toString('base64')
  },
  finish() { finishes++ },
}
globalThis.window = { AndroidSandbox: bridge, __singulaSandbox: 'token', setTimeout }
status = 'ok'
assert(await checkSandbox('folder', controller.signal))
const input = { lang: 'python', code: 'print(42)', file_id: 'one', filename: '统计.xlsx' }
for (const args of [{ filename: '../no.txt' }, { timeout: 61 }, { code: '大'.repeat(11000) },
  { space: 'other' }, { file_id: 'other' }, { lang: 'unknown' }]) {
  await assert.rejects(runSandbox({ input: { ...input, ...args } }, ctx))
}
assert.equal(calls, 1)
const { file } = await runSandbox({ input }, ctx)
assert.equal(chunks.length, 3)
assert.deepEqual(new Uint8Array(await file.blob.arrayBuffer()), data.slice().reverse())
assert.match(file.blob.type, /spreadsheetml/)
status = 'timeout'
await assert.rejects(runSandbox({ input }, ctx), /timeout/)
status = 'running'
const task = runSandbox({ input }, ctx)
setTimeout(() => controller.abort(), 35)
await assert.rejects(task, { name: 'AbortError' })
assert.equal(calls, 4)
assert.equal(finishes, 4)
console.log('PASS self-check, attachment scope, UTF-8 and argument limits, chunking, timeout and abort')
assert.match(currentSandboxTool().description,/No network/)
bridge.networkState = key => key === 'token' ? 'on' : 'off'
assert.match(currentSandboxTool().description,/Network enabled.*WebSocket/)
const big = { ...ctx, signal: new AbortController().signal,
  messages: [{files:[{id:'one',size:90*1024*1024}]}],
  range: async (id,size,start,end) => {
    assert.deepEqual([id,size,start,end],['one',90*1024*1024,42000000,42000000+data.length])
    return data
  },
  load: () => { throw Error('Unexpected full read') },
}
status = 'ok'
await assert.rejects(runSandbox({input},big), /file_offset/)
await assert.rejects(runSandbox({input:{...input,file_bytes:8388609}},big), /file_bytes/)
const slice = await runSandbox({input:{...input,file_offset:42000000,file_bytes:data.length}},big)
assert.deepEqual(new Uint8Array(await slice.file.blob.arrayBuffer()), data.slice().reverse())
console.log('PASS network capability and bounded sandbox reads from 90 MiB workspace file')
