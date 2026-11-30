import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { Button } from '../base/Button.js'
import {
  disconnectAndroidCode,
  hideAndroidCode,
  loadCodeConfig,
  saveCodeConfig,
  saveRelayPairing,
  setCodeAutoConnect,
  shouldAutoConnectCode,
  subscribeAndroidCodeState,
  type AndroidCodeState,
  type CodeConfig,
} from '../../services/code/androidCode.js'
import {
  clearCodeWorkspaceHandlers,
  patchCodeWorkspace,
  registerCodeWorkspaceHandlers,
} from '../../services/code/codeWorkspaceStore.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { clearPersistedGatewaySession, GatewayPanel } from './GatewayPanel.js'
import { disconnectGateway } from '../../services/code/gatewayClient.js'
import { parseRelayPairing } from '../../services/code/relayPairing.js'
import styles from './CodeView.module.css'

const statusKeys = {
  idle: 'codeIdle',
  verifyingHostKey: 'codeVerifyingHostKey',
  connecting: 'codeConnecting',
  startingDsh: 'codeStartingDsh',
  ready: 'codeReady',
  reconnecting: 'codeReconnecting',
  failed: 'codeFailed',
} as const

const nativeError = (error: unknown) => error instanceof Error ? error.message : String(error)

export const CodeView = ({ active }: { active: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [config, setConfig] = useState<CodeConfig>(loadCodeConfig)
  const [state, setState] = useState<AndroidCodeState>({ status: 'idle' })
  const autoConnectAttempted = useRef(false)
  const available = Boolean(window.AndroidCodeHost)
  const busy = state.status === 'connecting' || state.status === 'reconnecting'
  const ready = state.status === 'ready'
  const failed = state.status === 'failed'

  const connect = useCallback((nextConfig: CodeConfig, manual = true) => {
    if (manual) { setCodeAutoConnect(true) }
    setState({ status: 'connecting' })
    try {
      const offer = nextConfig.relayOffer.trim()
      parseRelayPairing(offer)
      saveRelayPairing(offer)
      setConfig((current) => ({ ...current, backend: 'gatewayRelay', relayOffer: offer }))
      setState({ status: 'ready' })
    } catch (error) {
      setState({ status: 'failed', message: nativeError(error) })
    }
  }, [])

  const disconnect = useCallback(() => {
    setCodeAutoConnect(false)
    clearPersistedGatewaySession()
    try {
      disconnectGateway()
      disconnectAndroidCode()
      setState({ status: 'idle' })
      patchCodeWorkspace({
        connected: false,
        connectionStatus: 'idle',
        agents: [],
        activeSessionId: '',
        activeNativeSessionId: '',
        activeCwd: '',
        activeChatView: 'conversation',
        liveSessions: [],
        historySessions: [],
        historyLoading: false,
        gitChangedCount: 0,
      })
    } catch (error) {
      setState({ status: 'failed', message: nativeError(error) })
    }
  }, [])

  useEffect(() => subscribeAndroidCodeState(setState), [])

  useEffect(() => {
    patchCodeWorkspace({ connected: ready, connectionStatus: state.status })
  }, [ready, state.status])

  useEffect(() => {
    registerCodeWorkspaceHandlers({ disconnectRelay: disconnect })
    return () => clearCodeWorkspaceHandlers(['disconnectRelay'])
  }, [disconnect])

  useEffect(() => {
    saveCodeConfig(config)
  }, [config])

  useEffect(() => {
    if (!active) { hideAndroidCode() }
  }, [active])

  useEffect(() => {
    if (autoConnectAttempted.current) { return }
    autoConnectAttempted.current = true
    if (available && config.relayOffer.trim() && shouldAutoConnectCode()) {
      connect(config, false)
    }
  }, [available, config, connect])

  const updateRelayOffer = (value: string) => {
    setConfig((current) => ({ ...current, backend: 'gatewayRelay', relayOffer: value }))
  }
  const disabled = !available || busy

  const statusTone = ready
    ? styles.statusReady
    : busy
      ? styles.statusBusy
      : failed
        ? styles.statusError
        : ''

  return (
    <section className={clsx(styles.view, ready && styles.viewReady)} aria-label={t('codeTab')}>
      {isMobile ? <MobileHeader /> : (
        !ready ? (
          <header className={styles.header} data-testid="code-header">
            <div className={styles.headerTitle}>
              <span className={styles.headerBadge} aria-hidden="true">{'>_'}</span>
              <h2>{t('codeTitle')}</h2>
            </div>
          </header>
        ) : null
      )}

      {!ready ? (
        <div className={styles.setupScroll}>
          <div className={styles.setupContainer}>
            {!available ? <p className={styles.notice} role="note">{t('codeAndroidRequired')}</p> : null}
            {state.message ? (
              <p className={failed ? styles.error : styles.notice}
                role={failed ? 'alert' : 'status'}>{state.message}</p>
            ) : null}

            <form className={styles.settings} autoComplete="off" data-testid="code-connection-settings"
              onSubmit={(event) => {
                event.preventDefault()
                if (!ready && !disabled) { connect(config) }
              }}>
              <div className={styles.settingsHeader}>
                <div className={styles.settingsHeading}>
                  <h3>{t('codeRelaySettings')}</h3>
                </div>
                <div className={clsx(styles.status, statusTone)} role="status" aria-live="polite"
                  data-testid="code-connection-status">
                  <span className={ready ? styles.readyDot : styles.statusDot} />
                  {t(statusKeys[state.status])}
                </div>
              </div>

              <div className={styles.grid}>
                <div className={`${styles.field} ${styles.wide}`}>
                  <label htmlFor="code-relay-offer">{t('codeRelayPairing')}</label>
                  <textarea id="code-relay-offer" name="relayOffer" rows={4} value={config.relayOffer}
                    disabled={disabled} required autoComplete="off" spellCheck={false}
                    placeholder={t('codeRelayPairingPlaceholder')}
                    onChange={(event) => updateRelayOffer(event.target.value)} />
                  <span className={styles.hint}>{t('codeRelayPairingHint')}</span>
                </div>
              </div>

              <div className={styles.quickSetup}>
                <strong>{t('codeRelayQuickSetupTitle')}</strong>
                <p>{t('codeRelayQuickSetupDesc')}</p>
                <code className={styles.quickSetupCmd}>cd gateway &amp;&amp; npm run setup</code>
              </div>

              <div className={styles.actions}>
                <Button type="submit" size="m" className={styles.connectBtn} disabled={disabled}>
                  {failed ? t('retry') : t('codeConnect')}
                </Button>
                {state.status !== 'idle' && !failed ? (
                  <Button variant="outlined" size="m" onClick={disconnect}>{t('codeDisconnect')}</Button>
                ) : null}
              </div>
            </form>
          </div>
        </div>
      ) : (
        <>
          {state.message ? (
            <p className={styles.inlineNotice} role="status">{state.message}</p>
          ) : null}
          <GatewayPanel port={0} token="" relayOffer={config.relayOffer} />
        </>
      )}
    </section>
  )
}
