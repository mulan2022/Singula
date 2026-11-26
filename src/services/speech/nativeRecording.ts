export const readNativeRecording = async (id: string, signal: AbortSignal): Promise<Blob> => {
  const response = await fetch(`/_voice_audio/${encodeURIComponent(id)}`, { signal, cache: 'no-store' })
  if (!response.ok) { throw new Error('Missing native recording') }
  return response.blob()
}
