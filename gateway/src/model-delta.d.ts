export type ModelDelta = { checksum: string; hashes: string[]; chunks: string[] }
export function planModelBody(body: string, bytes: Uint8Array, signal?: AbortSignal | null): Promise<{
  ids: Set<string>
  batch: (ids: Iterable<string>) => ModelDelta
} | null>
