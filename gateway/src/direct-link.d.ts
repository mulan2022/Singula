type DirectRoute = 'lan' | 'p2p' | 'ipv6' | 'direct' | 'turn'
export type Route = DirectRoute | 'relay' | 'trying-lan' | 'trying-wan' | 'waiting-lan'
type PeerHooks = {
  wan: boolean
  signal: (value: unknown) => void
  lanOnly: boolean
  route: (route: DirectRoute) => void
  open: (route: DirectRoute) => void
  fail: () => void
  packet: (value: string) => void
}
type Peer = { signal(value: unknown): void; send(data: string): void; close(): void }
export declare function createRtcPeer(ctor: typeof RTCPeerConnection, initiator: boolean, hooks: PeerHooks): Peer
export declare class DirectLink {
  constructor(options: {
    mode: 'lan' | 'auto' | 'fixed'
    initiator: boolean
    create(hooks: PeerHooks): Peer
    relay(data: string): void
    deliver(data: string): void
    changed(route: Route): void
  })
  start(): void
  detach(onLost: () => void): boolean
  useRelay(): void
  receive(data: string): boolean
  send(data: string): boolean
  close(): void
}
