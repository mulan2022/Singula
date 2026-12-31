import type { ClientTool, InlineImageBlock, ToolResultBlock, ToolUseBlock } from '../api/types.js'
import type { RunClientTool } from '../api/toolStep.js'

export const codeModeTool: ClientTool = {
  name: 'code_mode',
  description: 'Run an isolated async JavaScript function body to combine enabled local tools. Use await tools.NAME({...}), toolNames, describeTool(name), text(value) or return. Includes deferred tools. JSON results become objects, plain text stays text, errors throw. Images are forwarded separately. No browser, direct network, Node or device APIs. Up to 20 calls. Await every call. All permissions and user instructions still apply.',
  input_schema: {
    type: 'object', required: ['code'], additionalProperties: false,
    properties: { code: { type: 'string', description: 'JavaScript without fences. Example: const r=await tools.chat_files_list({scope:"current"}); return r.files.map(f=>f.name)' } },
  },
}

const parallel = new Set(['web_search', 'web_fetch', 'mem_search', 'mem_fetch', 'mem_entity', 'diary_search', 'chat_files_list'])
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000)

function validate(tool: ClientTool, input: unknown) {
  const { properties, required } = tool.input_schema
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    required.some((key) => !Object.hasOwn(input, key))) { throw Error('Check required arguments for ' + tool.name) }
  for (const [key, value] of Object.entries(input)) {
    const field = properties[key]
    if (!Object.hasOwn(properties, key) ||
      (field.type === 'string' && (typeof value !== 'string' || (field.enum && !field.enum.includes(value)))) ||
      (field.type === 'integer' && (typeof value !== 'number' || !Number.isSafeInteger(value) ||
        value < (field.minimum ?? -Infinity) || value > (field.maximum ?? Infinity))) ||
      (field.type === 'array' && (!Array.isArray(value) || value.some((item) => typeof item !== 'string') ||
        value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? Infinity)))) {
      throw Error('Invalid argument ' + key + ' for ' + tool.name)
    }
  }
}

function toolValue(content: ToolResultBlock['content'], images: InlineImageBlock[]) {
  if (typeof content !== 'string') {
    return content.map((part) => {
      if (part.type === 'text') { return part.text }
      if (images.length >= 4) { throw Error('Image limit reached.') }
      images.push(part)
      return { image: images.length }
    })
  }
  // Attachment receipts follow the JSON line returned by linux_run.
  const split = content.indexOf('\nAttached ')
  try {
    const value = JSON.parse(split < 0 ? content : content.slice(0, split))
    return split < 0 ? value : { ...value, attachment: content.slice(split + 1) }
  } catch { return content }
}

export async function runCodeMode(
  call: ToolUseBlock, catalog: ClientTool[], execute: RunClientTool, signal: AbortSignal,
): Promise<ToolResultBlock> {
  const result = (content: ToolResultBlock['content'], is_error = false): ToolResultBlock =>
    ({ type: 'tool_result', tool_use_id: call.id, content, is_error })
  const code = (call.input as { code?: unknown } | null)?.code
  if (typeof code !== 'string' || !code.trim() || code.length > 12000) {
    return result('Provide a JavaScript function body of 1–12000 characters.', true)
  }
  signal.throwIfAborted()
  const definitions = catalog.filter((tool) => tool.name !== codeModeTool.name)
  const allowed = new Map(definitions.map((tool) => [tool.name, tool]))
  const images: InlineImageBlock[] = []
  const receipts: string[] = []
  const running = new Set<Promise<void>>()
  let worker: Worker | undefined
  try {
    const engine = new Worker(new URL('./codeWorker.ts', import.meta.url))
    worker = engine
    return await new Promise<ToolResultBlock>((resolve) => {
      let stopped = false
      let serial = Promise.resolve()
      let calls = 0
      const finish = (output: string, failed = false) => {
        if (stopped) { return }
        stopped = true
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        engine.terminate()
        const summary = [output, ...receipts.filter((line) => !output.includes(line))].filter(Boolean).join('\n')
          || 'Completed without output. Use text(value) or return a value.'
        resolve(result(images.length ? [{ type: 'text', text: summary }, ...images] : summary, failed))
      }
      const abort = () => finish('Code Mode cancelled.', true)
      const timeout = window.setTimeout(() => finish('Code Mode timed out.', true), 240000)
      signal.addEventListener('abort', abort, { once: true })
      engine.onerror = (event) => finish(event.message || 'Code Mode worker unavailable.', true)
      engine.onmessageerror = () => finish('Unreadable worker message.', true)
      engine.onmessage = ({ data }) => {
        if (stopped) { return }
        if (data.type === 'done') {
          finish(data.output + (data.truncated ? '\n[truncated]' : ''))
          return
        }
        if (data.type === 'error') { finish(data.message, true); return }
        if (data.type !== 'call' || data.id !== ++calls || calls > 20) {
          finish('Invalid call or too many tools.', true)
          return
        }
        const { name, payload, id } = data
        const invoke = async () => {
          if (stopped || signal.aborted) { return }
          let response: string
          try {
            const spec = allowed.get(name)
            if (!spec) { throw Error('Tool unavailable: ' + name) }
            const input: unknown = JSON.parse(payload)
            validate(spec, input)
            const reply = await execute({ type: 'tool_use', name, id: call.id + ':' + id, input })
            if (reply.is_error) { throw Error(typeof reply.content === 'string' ? reply.content : 'Tool failed.') }
            if (typeof reply.content === 'string' && (name === 'linux_run' || name.startsWith('create_') || name === 'generate_image')) {
              const receipt = reply.content.split('\n').at(-1)
              if (receipt?.startsWith('Attached ')) { receipts.push(receipt) }
            }
            response = JSON.stringify({ value: toolValue(reply.content, images) })
            if (response.length > 512000) { throw Error('Tool response too large. Request a smaller range.') }
          } catch (error) { response = JSON.stringify({ error: errorMessage(error) }) }
          if (!stopped) { engine.postMessage({ id, result: response }) }
        }
        // Independent reads can overlap. Serialize state changes, attachments and phone actions.
        const task = parallel.has(name) ? invoke() : (serial = serial.then(invoke))
        running.add(task)
        void task.finally(() => running.delete(task))
      }
      engine.postMessage({ code, definitions })
    })
  } catch (error) {
    return result(errorMessage(error), true)
  } finally {
    worker?.terminate()
    await Promise.allSettled(running)
    signal.throwIfAborted()
  }
}
