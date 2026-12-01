import { providers, type ModelSelection } from './providers.js'
import type { ClientTool, MessageParam } from './types.js'

export const claudeToolChangesBeta = 'inline-tools-2026-09-15'
export const ephemeralCache = { type: 'ephemeral' } as const

export const supportsClaudeToolChanges = ({ provider, model }: ModelSelection, base: string) =>
  provider === 'claude' && base === providers.claude.base &&
  /^claude-(?:opus-5-5|opus-5|opus-4-8|sonnet-5-5|haiku-5-5|fable-5(?:-[12])?|mythos-5(?:-[12])?)(?:-\d{8}|-latest)?$/.test(model)

type ToolReference = { type: 'tool_reference'; name: string }
type SystemBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_removal'; tool: ToolReference }
  | { type: 'tool_addition'; tool: ToolReference | { type: 'tool_definition'; definition: ClientTool } }

/** Replay tool changes in the same positions as their original user turns. */
export const applyClaudeToolChanges = (messages: readonly MessageParam[], baseTools: ClientTool[], allowTools: boolean) => {
  const baseline = new Map(baseTools.map((tool) => [tool.name, JSON.stringify(tool)]))
  let active = new Map(baseline)
  let instructions: string | undefined
  const output: (MessageParam | { role: 'system'; content: SystemBlock[] })[] = []
  for (const message of messages) {
    if (message.role !== 'claude_tool_context') {
      output.push(message)
      continue
    }
    const next = new Map(message.content.tools.map((tool) => [tool.name, JSON.stringify(tool)]))
    const changes: SystemBlock[] = []
    for (const name of active.keys()) {
      if (!next.has(name)) {
        changes.push({ type: 'tool_removal', tool: { type: 'tool_reference', name } })
      }
    }
    for (const tool of message.content.tools) {
      const definition = next.get(tool.name)
      if (active.get(tool.name) !== definition) {
        changes.push({ type: 'tool_addition', tool: baseline.get(tool.name) === definition
          ? { type: 'tool_reference', name: tool.name }
          : { type: 'tool_definition', definition: tool } })
      }
    }
    active = next
    if (instructions !== message.content.instructions) {
      instructions = message.content.instructions
      changes.push({ type: 'text', text: [
        'The following Singula instructions replace the previous Singula instructions about available tools and this turn’s context.',
        instructions,
      ].filter(Boolean).join('\n\n') })
    }
    if (changes.length) {
      output.push({ role: 'system', content: changes })
    }
  }
  if (!allowTools && active.size) {
    output.push({ role: 'system', content: Array.from(active.keys(), (name) => ({
      type: 'tool_removal', tool: { type: 'tool_reference', name },
    })) })
  }
  // Warm the prefix before tool changes as well as the end of the request. Keep
  // the previous checkpoint in reach when a new turn adds more than 20 blocks.
  const checkpoints = output.flatMap((message, index) => message.role === 'user' &&
    (typeof message.content === 'string' || !message.content.some(({ type }) => type === 'tool_result')) ? [index] : []).slice(-2)
  return output.map((message, index) => {
    if (message.role !== 'user' || !checkpoints.includes(index)) {
      return message
    }
    const blocks = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content
    const last = blocks.at(-1)
    return last ? { ...message, content: [...blocks.slice(0, -1), { ...last, cache_control: ephemeralCache }] } : message
  })
}
