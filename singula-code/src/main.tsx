import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { setupTheme } from '../../src/app/theme.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from '../../src/app/viewport.js'
import { useTranslate } from '../../src/i18n/index.js'
import { CodeView } from '../../src/components/code/CodeView.js'
import { CodeSiderBody } from '../../src/components/sider/CodeSiderBody.js'
import { closeMobileSider, useMobileSider } from '../../src/components/sider/mobileSiderState.js'
import { Toast } from '../../src/components/base/Toast.js'
import { setAppSection } from '../../src/services/code/appSection.js'
import { harnessLabel, useCodeWorkspace } from '../../src/services/code/codeWorkspaceStore.js'
import { gatewayRoute, gatewayRoutePolicy, selectGatewayRoute, subscribeGatewayRoute, subscribeGatewayMessages } from '../../src/services/code/gatewayClient.js'
import { ensureKatex } from '../../src/services/markdown/katex.js'
import '../../src/app/theme.css'
import '../../src/app/global.css'
import '../../src/app/cosmos.css'
import './code.css'
import './activity.css'

type ExternalDone = { id: string; name: string; cwd: string; agent: string }
type Update = { external?: ExternalDone; session: string; title: string; agent: string; failed: boolean; time: number }

function Activity() {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [updates, setUpdates] = useState<Update[]>([])
  const live = useCodeWorkspace(state => state.liveSessions)
  const connected = useCodeWorkspace(state => state.connected)
  useEffect(() => {
    if (!connected) { setUpdates([]); setOpen(false); return }
    return subscribeGatewayMessages(message => {
      if (message.type !== 'session/event' || message.event.kind !== 'turn_ended') return
      const outcome = message.event.outcome.kind
      if (outcome === 'aborted') return
      const item = useCodeWorkspace.getState().liveSessions.find(row => row.sessionId === message.sessionId)
      if (!item) return
      const update = { session: item.sessionId, title: item.title, agent: item.agent, failed: outcome === 'failed', time: Date.now() }
      setUpdates(previous => [update, ...previous].slice(0, 50))
    })
  }, [connected])
  useEffect(() => {
    if (!connected) return
    const completed = (event: Event) => {
      const external = (event as CustomEvent<ExternalDone>).detail
      const update = { external, session: external.id, title: external.name, agent: external.agent, failed: false, time: Date.now() }
      setUpdates(previous => [update, ...previous].slice(0, 50))
    }
    window.addEventListener('singula-history-done', completed)
    return () => window.removeEventListener('singula-history-done', completed)
  }, [connected])
  const reply = (session: string, external?: ExternalDone) => {
    const state = useCodeWorkspace.getState()
    if (external) {
      state.handlers.resumeHistorySession?.({ ...external, preview: '', updatedAt: Date.now() }, external.agent)
      closeMobileSider()
      setOpen(false)
      return
    }
    if (!state.liveSessions.some(row => row.sessionId === session)) return
    state.handlers.attachLiveSession?.(session)
    closeMobileSider()
    setOpen(false)
    requestAnimationFrame(() => document.getElementById('gateway-prompt')?.focus())
  }
  return <div className="activity">
    <button aria-expanded={open} onClick={() => setOpen(!open)}>{t('codeActivity')}{updates.length ? ' · ' + updates.length : ''}</button>
    {open && <>
      <button className="backdrop" aria-label={t('close')} onClick={() => setOpen(false)} />
      <section>
        <strong>{t('codeActivity')}</strong>
        {!updates.length ? <p>{t('codeNoActivity')}</p> : null}
        {updates.map((item, index) => <article key={item.time + '-' + index}>
          <div><strong>{t(item.failed ? 'gatewayNotifyFailedTitle' : 'gatewayNotifyDoneTitle', { agent: harnessLabel(item.agent) })}</strong>
            <time>{new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
            <p>{item.title}</p></div>
          <button disabled={!item.external && !live.some(row => row.sessionId === item.session)}
            onClick={() => reply(item.session, item.external)}>{t('codeReply')}</button>
        </article>)}
      </section>
    </>}
  </div>
}

function RouteSelector() {
  const t = useTranslate()
  const policy = useSyncExternalStore(subscribeGatewayRoute, gatewayRoutePolicy)
  const route = useSyncExternalStore(subscribeGatewayRoute, gatewayRoute)
  return <div className="route-picker">
    <label>{t('gatewayRouteChoice')}
      <select data-testid="route-policy" value={policy} onChange={event => selectGatewayRoute(event.target.value)}>
        <option value="auto">{t('gatewayRouteAuto')}</option>
        <option value="fixed">{t('gatewayRouteFixed')}</option>
        <option value="relay">{t('gatewayRoutePinnedRelay')}</option>
      </select>
    </label>
    {policy === 'fixed' && <small>{route !== 'lan' && <strong>{t('gatewayRouteWaiting')} · </strong>}{t('gatewayRouteHint')}</small>}
  </div>
}

function CodeApp() {
  const mobile = useIsMobile()
  const ref = useMobileViewport(mobile)
  usePreventPageScroll(mobile)
  const drawer = useMobileSider(state => state.open)
  const t = useTranslate()
  return <div className="code-frame" ref={ref}>
    {mobile && drawer && <button className="backdrop" aria-label={t('close')} onClick={closeMobileSider} />}
    {(!mobile || drawer) && <aside className="code-side"><header>Singula Code</header><RouteSelector /><CodeSiderBody /></aside>}
    <main className="code-main"><CodeView active /></main>
    <Activity />
    <Toast />
  </div>
}

setupTheme()
ensureKatex()
setAppSection('code')
createRoot(document.getElementById('root') as HTMLElement).render(<CodeApp />)
