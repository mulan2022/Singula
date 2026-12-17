export type Route = 'relay' | 'trying-lan' | 'trying-wan' | 'lan' | 'p2p' | 'waiting-lan'
type PeerHooks = {
  wan: boolean
  signal: (value: unknown) => void
  open: () => void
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
  receive(data: string): boolean
  send(data: string): boolean
  close(): void
}
