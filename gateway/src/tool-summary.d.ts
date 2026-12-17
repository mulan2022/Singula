export type ToolSummary = {
  kind: 'command' | 'edit' | 'image' | 'read' | 'tool'
  command: boolean
  label: string
  pictures: { path?: string; src?: string }[]
  patches: { path: string; kind: string; diff: string }[]
}
export function workspaceRelativePath(reference: string, cwd: string): string
export function describeTool(detail: {
  name: string; input: string; output: string; images: string[]
  changes?: Array<{ path: string; kind: string }>
}, cwd: string, agent?: string): ToolSummary
