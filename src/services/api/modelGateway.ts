import { create } from 'zustand'
import { setCodeAutoConnect, shouldAutoConnectCode } from '../code/androidCode.js'
import {
  connectGatewayRelay, disconnectGateway, gatewayRoute, modelRelayRequested, subscribeGatewayRoute,
} from '../code/gatewayClient.js'
import { parseRelayPairing } from '../code/relayPairing.js'

declare global {
  interface Window {
    AndroidModelGateway?: { saved(): string; save(pairing: string): boolean }
  }
}

const savedPairing = () => {
  try { return window.AndroidModelGateway?.saved() ?? '' } catch { return '' }
}

export const useModelGateway = create<{
  saved: boolean
  connecting: boolean
  route: ReturnType<typeof gatewayRoute>
  error: boolean
}>(() => ({ saved: !!savedPairing(), connecting: false, route: 'offline', error: false }))

const updateRoute = () => {
  const route = gatewayRoute()
  useModelGateway.setState({ route, connecting: modelRelayRequested() && route === 'offline' })
}
subscribeGatewayRoute(updateRoute)

export const connectModelGateway = (value = '') => {
  const offer = value.trim() || savedPairing()
  try {
    parseRelayPairing(offer)
    if (value.trim() && !window.AndroidModelGateway?.save(offer)) { throw new Error('Pairing unavailable') }
    connectGatewayRelay(offer, 'models')
    setCodeAutoConnect(true)
    useModelGateway.setState({ saved: true, error: false })
    updateRoute()
    return true
  } catch {
    useModelGateway.setState({ error: true })
    return false
  }
}

export const restoreModelGateway = () => {
  if (modelRelayRequested() || !shouldAutoConnectCode() || !useModelGateway.getState().saved) { return }
  connectModelGateway()
}

export const disconnectModelGateway = () => {
  setCodeAutoConnect(false)
  disconnectGateway()
  useModelGateway.setState({ route: 'offline', connecting: false, error: false })
}
