import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  CODE_IDLE_TIMEOUT_VALUES,
  harnessLabel,
  setCodeIdleTimeoutMs,
  useCodeWorkspace,
} from '../../services/code/codeWorkspaceStore.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { closeSettings } from './settingsDialogState.js'
import settingsStyles from './Settings.module.css'
import styles from './CodeSettings.module.css'

const IDLE_OPTION_KEYS: Record<number, TranslationKey> = {
  [30 * 60 * 1000]: 'codeIdle30m',
  [60 * 60 * 1000]: 'codeIdle1h',
  [3 * 60 * 60 * 1000]: 'codeIdle3h',
  [6 * 60 * 60 * 1000]: 'codeIdle6h',
  [12 * 60 * 60 * 1000]: 'codeIdle12h',
  [24 * 60 * 60 * 1000]: 'codeIdle24h',
  0: 'codeIdleNever',
}

const projectName = (cwd: string) => {
  const normalized = cwd.replace(/[\\/]+$/u, '')
  return normalized.split(/[\\/]/u).at(-1) || cwd
}

export const CodeSettings = () => {
  const t = useTranslate()
  const connected = useCodeWorkspace((state) => state.connected)
  const liveSessions = useCodeWorkspace((state) => state.liveSessions)
  const sessionIdleMs = useCodeWorkspace((state) => state.sessionIdleMs)
  const handlers = useCodeWorkspace((state) => state.handlers)

  const idleOptions = CODE_IDLE_TIMEOUT_VALUES.map((value) => ({
    value: String(value),
    label: t(IDLE_OPTION_KEYS[value]),
  }))

  return (
    <div className={settingsStyles.sectionStack}>
      <div className={settingsStyles.groupCard}>
        <div className={settingsStyles.groupLabel}>{t('codeSettingsRelayGroup')}</div>
        <div className={styles.row}>
          <div className={styles.meta}>
            <div className={styles.titleRow}>
              <span className={styles.label}>{t('codeBackendGatewayRelay')}</span>
              <span className={clsx(styles.badge, connected && styles.badgeConnected)}>
                <span className={styles.dot} aria-hidden="true" />
                {t(connected ? 'codeReady' : 'codeIdle')}
              </span>
            </div>
            <p className={styles.desc}>{t('codeSettingsRelayDesc')}</p>
          </div>
          {connected ? (
            <Button
              variant="dangerOutlined"
              size="m"
              onClick={() => {
                handlers.disconnectRelay?.()
                closeSettings()
                showToast({ key: 'codeSettingsDisconnectedToast' })
              }}
            >
              {t('codeDisconnect')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className={settingsStyles.groupCard}>
        <div className={settingsStyles.groupLabel}>{t('codeSettingsAutoCloseGroup')}</div>
        <div className={styles.row}>
          <div className={styles.meta}>
            <span className={styles.label}>{t('codeSettingsIdleTimeout')}</span>
            <p className={styles.desc}>{t('codeSettingsIdleTimeoutDesc')}</p>
          </div>
          <Select
            ariaLabel={t('codeSettingsIdleTimeout')}
            value={String(sessionIdleMs)}
            options={idleOptions}
            onChange={(value) => {
              const parsed = Number(value)
              if (Number.isFinite(parsed)) {
                setCodeIdleTimeoutMs(parsed)
              }
            }}
          />
        </div>
      </div>

      <div className={settingsStyles.groupCard}>
        <div className={styles.groupHeaderRow}>
          <div className={settingsStyles.groupLabel}>
            {t('codeSettingsOpenSessionsGroup')}{liveSessions.length > 0 ? ` · ${liveSessions.length}` : ''}
          </div>
          {liveSessions.length > 1 ? (
            <Button
              variant="dangerOutlined"
              size="s"
              onClick={() => handlers.closeAllLiveSessions?.()}
            >
              {t('codeSettingsCloseAllSessions')}
            </Button>
          ) : null}
        </div>
        {liveSessions.length === 0 ? (
          <p className={styles.empty}>{t('codeSettingsNoOpenSessions')}</p>
        ) : (
          <div className={styles.sessionList}>
            {liveSessions.map((item) => (
              <div key={item.sessionId} className={styles.sessionItem}>
                <div className={styles.sessionInfo}>
                  <span className={clsx(styles.dot, styles.dotGreen, item.running && styles.dotPulse)} aria-hidden="true" />
                  <div className={styles.sessionText}>
                    <span className={styles.sessionTitle}>{item.title || projectName(item.cwd)}</span>
                    <span className={styles.sessionSub}>
                      {harnessLabel(item.agent)} · {projectName(item.cwd)} · {t(item.running ? 'gatewayRunning' : 'gatewayReady')}
                    </span>
                  </div>
                </div>
                <Button
                  variant="outlined"
                  size="s"
                  onClick={() => handlers.closeLiveSession?.(item.sessionId)}
                >
                  {t('codeSiderCloseSession')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
