import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { harnessLabel } from '../../services/code/codeWorkspaceStore.js'
import { sendGatewayCommand, subscribeGatewayMessages, subscriptionAgents, type GatewayQuotaResult, type SubscriptionAgent } from '../../services/code/gatewayClient.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './CodeQuotaButton.module.css'

const quotaViews = [...subscriptionAgents, 'dsh'] as const
type QuotaView = typeof quotaViews[number]

type QuotaButtonProps = { agents: readonly SubscriptionAgent[]; preferredAgent: string }

const QuotaDialog = ({ agents, preferredAgent, onClose }: QuotaButtonProps & { onClose: () => void }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const [agent, setAgent] = useState<QuotaView>(() =>
    quotaViews.find((item) => item === preferredAgent) ?? agents[0] ?? quotaViews[0])
  const [checked, setChecked] = useState<{ agent: SubscriptionAgent; result: GatewayQuotaResult | null }>()
  const [attempt, setAttempt] = useState(0)
  const available = agent !== 'dsh' && agents.includes(agent)
  const result = checked?.agent === agent ? checked.result : undefined

  useEffect(() => {
    if (!available) { return }
    setChecked(undefined)
    const requestId = crypto.randomUUID()
    const unsubscribe = subscribeGatewayMessages((message) => {
      if (message.type === 'gateway/close') { finish(null); return }
      if (message.type === 'subscription/quotas/result' && message.requestId === requestId && message.agent === agent) {
        finish(message)
      }
    })
    const timer = window.setTimeout(() => finish(null), 50_000)
    const stop = () => { window.clearTimeout(timer); unsubscribe() }
    const finish = (snapshot: GatewayQuotaResult | null) => {
      stop()
      setChecked({ agent, result: snapshot })
    }
    try { sendGatewayCommand({ type: 'subscription/quotas', requestId, agent }) } catch { finish(null) }
    return stop
  }, [agent, attempt, available])

  const windowLabel = (minutes: number) => minutes % 1440 === 0
    ? t('gatewayQuotaDays', { count: minutes / 1440 })
    : minutes % 60 === 0 ? t('gatewayQuotaHours', { count: minutes / 60 }) : t('gatewayQuotaMinutes', { count: minutes })
  const reset = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const name = harnessLabel(agent)
  const message = agent === 'dsh' ? 'gatewayQuotaDsh'
    : !available ? 'gatewayQuotaUpgrade'
      : result?.reason === 'subscription_required' ? 'gatewayQuotaClaudeSubscription'
        : result?.reason === 'cli_update_required' ? 'gatewayQuotaClaudeUpdate'
          : result === undefined ? 'gatewayQuotaLoading' : 'gatewayQuotaUnavailable'

  return (
    <Modal title={t('gatewayQuotas')} onClose={onClose} closable mainClassName={styles.body}
      footer={available ? <Button size="s" variant="outlined" disabled={result === undefined}
        onClick={() => { setChecked(undefined); setAttempt((value) => value + 1) }}>{t('gatewayQuotaRefresh')}</Button> : undefined}>
      <div className={styles.providers} role="group" aria-label={t('gatewayQuotas')}>
        {quotaViews.map((item) => (
          <Button key={item} size="s" variant={item === agent ? 'primary' : 'outlined'} aria-pressed={item === agent}
            onClick={() => { if (item !== agent) { setChecked(undefined); setAgent(item) } }}>
            {harnessLabel(item)}
          </Button>
        ))}
      </div>
      <section className={styles.provider} aria-label={name}>
        {available && result?.windows.length ? result.windows.map((window, index) => (
          <div className={styles.window} key={`${window.group}-${window.minutes}-${index}`}>
            <div className={styles.summary}>
              <span>{[window.group, windowLabel(window.minutes)].filter(Boolean).join(' · ')}</span>
              <span>{t('gatewayQuotaRemaining', { percent: percent.format(window.remainingPercent) })}</span>
            </div>
            <progress className={styles.progress} max={100} value={window.remainingPercent}
              aria-label={`${name} ${window.group ?? ''} ${windowLabel(window.minutes)}`} />
            {window.resetsAt ? <div className={styles.detail}>{t('gatewayQuotaReset', { time: reset.format(window.resetsAt) })}</div> : null}
          </div>
        )) : <p className={styles.detail} role="status">{t(message)}</p>}
      </section>
    </Modal>
  )
}

export const CodeQuotaButton = ({ agents, preferredAgent }: QuotaButtonProps) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="s" variant="outlined" onClick={() => setOpen(true)}>{t('gatewayQuotas')}</Button>
      {open ? <QuotaDialog key={preferredAgent} agents={agents} preferredAgent={preferredAgent}
        onClose={() => setOpen(false)} /> : null}
    </>
  )
}
