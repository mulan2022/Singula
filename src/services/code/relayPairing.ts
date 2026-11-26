export const DEFAULT_RELAY_ENDPOINT = 'wss://relay.paseo.sh'

export type RelayPairing = {
  serverId: string
  publicKey: string
  endpoint: string
  token: string
}

const fail = (): never => { throw new Error('Invalid Singula Relay pairing') }

/** Parses the private sgr1 pairing payload without ever persisting its token. */
export const parseRelayPairing = (value: string): RelayPairing => {
  const text = value.trim()
  if (!text.startsWith('sgr1.') || text.length > 4096) { fail() }
  try {
    const encoded = text.slice(5).replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(encoded + '='.repeat((4 - encoded.length % 4) % 4))
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { fail() }
    const record = parsed as Record<string, unknown>
    const serverId = record.serverId
    const publicKey = record.publicKey
    const token = record.token
    if (record.v !== 1 || typeof serverId !== 'string' ||
      !/^[A-Za-z0-9_-]{8,256}$/.test(serverId) || typeof publicKey !== 'string' ||
      !/^(?:[A-Za-z0-9+/]{43}=)$/.test(publicKey) || typeof token !== 'string' ||
      !token || token.length > 512 || record.endpoint !== DEFAULT_RELAY_ENDPOINT) { fail() }
    return {
      serverId: serverId as string,
      publicKey: publicKey as string,
      endpoint: DEFAULT_RELAY_ENDPOINT,
      token: token as string,
    }
  } catch {
    return fail()
  }
}

export const relayClientUrl = (pairing: RelayPairing, connectionId: string) => {
  const url = new URL('/ws', pairing.endpoint)
  url.searchParams.set('serverId', pairing.serverId)
  url.searchParams.set('role', 'client')
  url.searchParams.set('connectionId', connectionId)
  url.searchParams.set('v', '2')
  return url.toString()
}
