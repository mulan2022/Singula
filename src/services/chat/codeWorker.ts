import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise } from 'quickjs-emscripten-core'
import { QuickJSFFI } from '@jitl/quickjs-singlefile-browser-release-sync/ffi'
import loadModule from '@jitl/quickjs-singlefile-browser-release-sync/emscripten-module'
import type { ClientTool } from '../api/types.js'

// One disposable worker per invocation. The guest gets JSON and two narrow
// callbacks, never a reference to a browser object or a native bridge.
const send = (message: unknown) => self.postMessage(message)
const fail = (error: unknown) => send({ type: 'error', message: String(error).slice(0, 2000) })

async function run(code: string, definitions: ClientTool[]) {
  const engine = await newQuickJSWASMModuleFromVariant({
    type: 'sync', importFFI: async () => QuickJSFFI, importModuleLoader: async () => loadModule,
  })
  const vm = engine.newContext()
  const runtime = vm.runtime
  runtime.setMemoryLimit(24 * 1024 * 1024)
  runtime.setMaxStackSize(384 * 1024)
  let remaining = 5000
  let deadline = performance.now() + remaining
  runtime.setInterruptHandler(() => performance.now() > deadline)

  const pending = new Map<number, QuickJSDeferredPromise>()
  let seq = 0
  const output: string[] = []
  let capacity = 16000
  function text(line: string) {
    if (capacity <= 0) { return }
    output.push(line.slice(0, capacity))
    capacity -= line.length + 1
  }
  vm.newFunction('text', (line) => {
    if (line && capacity > 0) { text(vm.getString(line)) }
  }).consume((fn) => vm.setProp(vm.global, '__print', fn))
  vm.newFunction('call', (tool, args) => {
    if (++seq > 20) { throw Error('Code Mode allows up to 20 tool calls.') }
    const name = vm.getString(tool)
    const payload = vm.getString(args)
    if (name.length > 100 || payload.length > 65536) { throw Error('Tool arguments too large.') }
    const deferred = vm.newPromise()
    pending.set(seq, deferred)
    send({ type: 'call', id: seq, name, payload })
    return deferred.handle
  }).consume((fn) => vm.setProp(vm.global, '__call', fn))

  const start = performance.now()
  const setup = `
    const catalog = JSON.parse(${JSON.stringify(JSON.stringify(definitions))});
    const toolNames = Object.freeze(catalog.map(t => t.name));
    const describeTool = name => catalog.find(t => t.name === name);
    const tools = Object.freeze(Object.fromEntries(toolNames.map(name => [name, async (args = {}) => {
      const result = JSON.parse(await __call(name, JSON.stringify(args)));
      if (result.error) throw new Error(result.error);
      return result.value;
    }])));
    const text = value => __print(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value));
    const console = { log: (...args) => args.forEach(text) };
    (async () => {
      "use strict";
      ${code}
    })().then(value => { if (value !== undefined) text(value); })
  `
  const promise = vm.unwrapResult(vm.evalCode(setup, 'code-mode.js', { type: 'global' }))
  function pump(since: number) {
    deadline = since + remaining
    while (runtime.hasPendingJob()) {
      if (performance.now() > deadline) { throw Error('JavaScript execution timed out.') }
      vm.unwrapResult(runtime.executePendingJobs(64))
    }
    remaining -= performance.now() - since
    const state = vm.getPromiseState(promise)
    if (state.type === 'rejected') { throw Error(state.error.consume((e) => vm.getString(e))) }
    if (pending.size) { return }
    if (state.type === 'pending') { throw Error('Unresolved promise with no pending tool calls.') }
    state.value.dispose()
    promise.dispose()
    vm.dispose()
    send({ type: 'done', output: output.join('\n'), truncated: capacity < 0 })
  }
  self.onmessage = ({ data }) => {
    try {
      const deferred = pending.get(data.id)
      if (!deferred) { return }
      pending.delete(data.id)
      const since = performance.now()
      deadline = since + remaining
      vm.newString(data.result).consume((value) => deferred.resolve(value))
      pump(since)
    } catch (error) { fail(error) }
  }
  pump(start)
}

self.onmessage = ({ data }) => {
  self.onmessage = null
  void run(data.code, data.definitions).catch(fail)
}
