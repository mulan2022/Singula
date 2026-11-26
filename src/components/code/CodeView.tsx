import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { Button } from '../base/Button.js'
import {
  connectAndroidCode,
  disconnectAndroidCode,
  hideAndroidCode,
  loadCodeConfig,
  saveCodeConfig,
  saveRelayPairing,
  setCodeAutoConnect,
  shouldAutoConnectCode,
  showAndroidCode,
  subscribeAndroidCodeState,
  trustAndroidCodeHostKey,
  type AndroidCodeState,
  type CodeConfig,
} from '../../services/code/androidCode.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { GatewayPanel } from './GatewayPanel.js'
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
  const surfaceRef = useRef<HTMLDivElement>(null)
  const gatewayTokenRef = useRef('')
  const autoConnectAttempted = useRef(false)
  const available = Boolean(window.AndroidCodeHost)
  const busy = state.status === 'verifyingHostKey' || state.status === 'connecting' ||
    state.status === 'startingDsh' || state.status === 'reconnecting'
  const ready = state.status === 'ready'
  const failed = state.status === 'failed'

  const connect = useCallback((nextConfig: CodeConfig, manual = true) => {
    if (manual) { setCodeAutoConnect(true) }
    setState({ status: 'connecting' })
    gatewayTokenRef.current = nextConfig.token
    try {
      if (nextConfig.backend === 'gatewayRelay') {
        parseRelayPairing(nextConfig.relayOffer)
        saveRelayPairing(nextConfig.relayOffer.trim())
        setConfig((current) => ({ ...current, password: '', privateKey: '', passphrase: '', token: '' }))
        setState({ status: 'ready' })
        return
      }
      disconnectGateway()
      connectAndroidCode(nextConfig)
      setConfig((current) => ({ ...current, password: '', privateKey: '', passphrase: '', token: '' }))
    } catch (error) {
      setState({ status: 'failed', message: nativeError(error) })
    }
  }, [])

  useEffect(() => subscribeAndroidCodeState(setState), [])

  useEffect(() => {
    saveCodeConfig(config)
  }, [config])

  useEffect(() => {
    if (autoConnectAttempted.current) { return }
    autoConnectAttempted.current = true
    const configured = config.backend === 'gatewayRelay'
      ? Boolean(config.relayOffer.trim())
      : Boolean(config.host.trim() && config.username.trim())
    if (available && configured && shouldAutoConnectCode()) {
      connect(config, false)
    }
  }, [available, config, connect])

  useLayoutEffect(() => {
    if (!active || !ready || config.backend !== 'dsh') {
      hideAndroidCode()
      return
    }
    const surface = surfaceRef.current
    if (!surface) { return }
    let previous = ''
    const updateBounds = () => {
      const rect = surface.getBoundingClientRect()
      const scale = window.devicePixelRatio || 1
      const bounds = {
        x: Math.round(rect.left * scale),
        y: Math.round(rect.top * scale),
        width: Math.max(0, Math.round(rect.width * scale)),
        height: Math.max(0, Math.round(rect.height * scale)),
      }
      const serialized = JSON.stringify(bounds)
      if (bounds.width > 0 && bounds.height > 0 && serialized !== previous) {
        previous = serialized
        showAndroidCode(bounds)
      }
    }
    updateBounds()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateBounds)
    observer?.observe(surface)
    window.addEventListener('resize', updateBounds)
    window.visualViewport?.addEventListener('resize', updateBounds)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', updateBounds)
      window.visualViewport?.removeEventListener('resize', updateBounds)
      hideAndroidCode()
    }
  }, [active, ready, config.backend])

  const update = <K extends keyof CodeConfig>(key: K, value: CodeConfig[K]) => {
    setConfig((current) => ({ ...current, [key]: value }))
  }
  const disabled = !available || busy
  const disconnect = () => {
    setCodeAutoConnect(false)
    try {
      disconnectGateway()
      disconnectAndroidCode()
      gatewayTokenRef.current = ''
      setState({ status: 'idle' })
    } catch (error) {
      setState({ status: 'failed', message: nativeError(error) })
    }
  }
  const trustHostKey = () => {
    try {
      trustAndroidCodeHostKey()
    } catch (error) {
      setState({ status: 'failed', message: nativeError(error) })
    }
  }

  const backendLabel = config.backend === 'gatewayRelay'
    ? t('codeBackendGatewayRelay')
    : config.backend === 'dsh'
      ? t('codeBackendDsh')
      : t('codeBackendGateway')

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
            {state.status === 'verifyingHostKey' ? (
              <div className={styles.hostKey} role="group" aria-label={t('codeHostKeyTitle')}>
                <div className={styles.hostKeyHeader}>
                  <strong>{t('codeHostKeyTitle')}</strong>
                  <p>{t('codeHostKeyPrompt')}</p>
                </div>
                <code>{state.fingerprint || t('codeFingerprintUnavailable')}</code>
                <div className={styles.hostKeyActions}>
                  <Button size="s" onClick={trustHostKey}>{t('codeTrustHostKey')}</Button>
                </div>
              </div>
            ) : null}

            <form className={styles.settings} autoComplete="off" data-testid="code-connection-settings"
              onSubmit={(event) => {
                event.preventDefault()
                if (!ready && !disabled) { connect(config) }
              }}>
              <div className={styles.settingsHeader}>
                <div className={styles.settingsHeading}>
                  <h3>{t(config.backend === 'gatewayRelay' ? 'codeRelaySettings' : 'codeSettings')}</h3>
                </div>
                <div className={clsx(styles.status, statusTone)} role="status" aria-live="polite"
                  data-testid="code-connection-status">
                  <span className={ready ? styles.readyDot : styles.statusDot} />
                  {t(statusKeys[state.status])}
                </div>
              </div>

              <div className={styles.grid}>
                <div className={`${styles.field} ${styles.wide}`}>
                  <label htmlFor="code-backend">{t('codeBackend')}</label>
                  <select id="code-backend" name="backend" value={config.backend} disabled={disabled}
                    onChange={(event) => {
                      const backend = event.target.value as CodeConfig['backend']
                      setConfig((current) => ({
                        ...current,
                        backend,
                        mode: backend === 'dsh' ? 'managed' : 'attach',
                        remotePort: backend === 'dsh' ? 3080 : 8787,
                      }))
                    }}>
                    <option value="gateway">{t('codeBackendGateway')}</option>
                    <option value="gatewayRelay">{t('codeBackendGatewayRelay')}</option>
                    <option value="dsh">{t('codeBackendDsh')}</option>
                  </select>
                </div>
                {config.backend === 'gatewayRelay' ? (
                  <div className={`${styles.field} ${styles.wide}`}>
                    <label htmlFor="code-relay-offer">{t('codeRelayPairing')}</label>
                    <textarea id="code-relay-offer" name="relayOffer" rows={4} value={config.relayOffer}
                      disabled={disabled} required autoComplete="off" spellCheck={false}
                      placeholder={t('codeRelayPairingPlaceholder')}
                      onChange={(event) => update('relayOffer', event.target.value)} />
                    <span className={styles.hint}>{t('codeRelayPairingHint')}</span>
                  </div>
                ) : (
                  <>
                    <div className={styles.field}>
                      <label htmlFor="code-host">{t('codeHost')}</label>
                      <input id="code-host" name="host" className={styles.monoInput} value={config.host}
                        disabled={disabled} required placeholder="192.168.1.10"
                        onChange={(event) => update('host', event.target.value)} />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="code-port">{t('codePort')}</label>
                      <input id="code-port" name="port" className={styles.monoInput} type="number" min={1} max={65535}
                        value={config.port} disabled={disabled} required
                        onChange={(event) => update('port', Number(event.target.value))} />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="code-username">{t('codeUsername')}</label>
                      <input id="code-username" name="username" className={styles.monoInput} value={config.username}
                        disabled={disabled} required
                        onChange={(event) => update('username', event.target.value)} />
                    </div>
                    {config.backend === 'dsh' ? (
                      <div className={styles.field}>
                        <label htmlFor="code-mode">{t('codeMode')}</label>
                        <select id="code-mode" name="mode" value={config.mode} disabled={disabled}
                          onChange={(event) => update('mode', event.target.value as CodeConfig['mode'])}>
                          <option value="managed">{t('codeModeManaged')}</option>
                          <option value="attach">{t('codeModeAttach')}</option>
                        </select>
                      </div>
                    ) : null}
                    <div className={styles.field}>
                      <label htmlFor="code-auth">{t('codeAuth')}</label>
                      <select id="code-auth" name="auth" value={config.auth} disabled={disabled}
                        onChange={(event) => update('auth', event.target.value as CodeConfig['auth'])}>
                        <option value="password">{t('codeAuthPassword')}</option>
                        <option value="key">{t('codeAuthKey')}</option>
                      </select>
                    </div>
                    {config.backend === 'dsh' && config.mode === 'managed' ? (
                      <div className={`${styles.field} ${styles.wide}`}>
                        <label htmlFor="code-command">{t('codeCommand')}</label>
                        <input id="code-command" name="command" className={styles.monoInput} value={config.command}
                          disabled={disabled} onChange={(event) => update('command', event.target.value)} />
                      </div>
                    ) : (
                      <>
                        <div className={styles.field}>
                          <label htmlFor="code-remote-port">{t('codeRemotePort')}</label>
                          <input id="code-remote-port" name="remotePort" className={styles.monoInput} type="number"
                            min={1} max={65535} value={config.remotePort} disabled={disabled} required
                            onChange={(event) => update('remotePort', Number(event.target.value))} />
                        </div>
                        <div className={styles.field}>
                          <label htmlFor="code-token">{t('codeToken')}</label>
                          <input id="code-token" name="token" className={styles.monoInput} type="password"
                            value={config.token} disabled={disabled} autoComplete="new-password"
                            onChange={(event) => update('token', event.target.value)} />
                        </div>
                      </>
                    )}
                    {config.auth === 'password' ? (
                      <div className={styles.field}>
                        <label htmlFor="code-password">{t('codePassword')}</label>
                        <input id="code-password" name="password" type="password" value={config.password}
                          disabled={disabled} autoComplete="new-password"
                          onChange={(event) => update('password', event.target.value)} />
                      </div>
                    ) : (
                      <>
                        <div className={`${styles.field} ${styles.wide}`}>
                          <label htmlFor="code-private-key">{t('codePrivateKey')}</label>
                          <textarea id="code-private-key" name="privateKey" rows={5} value={config.privateKey}
                            disabled={disabled} spellCheck={false} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                            onChange={(event) => update('privateKey', event.target.value)} />
                        </div>
                        <div className={styles.field}>
                          <label htmlFor="code-passphrase">{t('codePassphrase')}</label>
                          <input id="code-passphrase" name="passphrase" type="password" value={config.passphrase}
                            disabled={disabled} autoComplete="new-password"
                            onChange={(event) => update('passphrase', event.target.value)} />
                        </div>
                      </>
                    )}
                  </>
                )}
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
          <form className={styles.settingsCompact} autoComplete="off" data-testid="code-connection-settings"
            onSubmit={(event) => event.preventDefault()}>
            <div className={styles.compactMeta}>
              <span className={styles.compactBrand}>{backendLabel}</span>
              {config.backend !== 'gatewayRelay' && config.host ? (
                <span className={styles.compactHost}>{config.host}</span>
              ) : null}
            </div>
            <div className={styles.compactRight}>
              <div className={clsx(styles.status, styles.statusReady)} role="status" aria-live="polite"
                data-testid="code-connection-status">
                <span className={styles.readyDot} />
                {t(statusKeys[state.status])}
              </div>
              <Button variant="outlined" size="s" className={styles.disconnectBtn} onClick={disconnect}>
                {t('codeDisconnect')}
              </Button>
            </div>
          </form>
          {state.message ? (
            <p className={styles.inlineNotice} role="status">{state.message}</p>
          ) : null}
          {config.backend !== 'dsh' ? (
            <GatewayPanel port={state.localPort ?? config.remotePort} token={gatewayTokenRef.current}
              relayOffer={config.backend === 'gatewayRelay' ? config.relayOffer : ''} />
          ) : (
            <div ref={surfaceRef} className={styles.nativeSurface} data-testid="android-code-surface"
              aria-label={t('codeNativeSurface')} />
          )}
        </>
      )}
    </section>
  )
}
