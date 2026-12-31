import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  getPhoneBridge,
  phoneSettingsChangeEvent,
  readPhoneTools,
  savePhoneSchedule,
  setPhoneFeature,
  validHeartbeatTime,
  heartbeatSeconds,
  isHeartbeatDuration,
  maxHeartbeatSeconds,
  requestPhoneCameraPermission,
  type HeartbeatSchedule,
  type PhoneFeature,
  saveOcrSettings,
  type OcrSettings,
  type PhoneToolsState,
} from '../../services/api/phoneBridge.js'
import { useChatStore } from '../../services/chat/store.js'
import { checkSandbox, enableSandbox, enableSandboxNetwork, runSandbox, sandboxNetwork, sandboxState, sandboxTool } from '../../services/chat/sandbox.js'
import { runCodeMode } from '../../services/chat/codeMode.js'
import { sandboxDiagnostics } from '../../services/chat/sandboxDiagnostics.js'
import { setCodeMode, setToolSearch, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { openCapturePreview } from './CapturePreview.js'
import { BackgroundReplyGuide } from './BackgroundReplyGuide.js'
import { SettingsList, SettingsRow } from './SettingsList.js'
import settings from './Settings.module.css'
import styles from './PhoneToolsSettings.module.css'

const paths = {
  code: 'm7 7-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  discovery: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  sandbox: 'M3 4h18v16H3Z M7 9l3 3-3 3 M13 15h4',
  floating: 'M5 18l-2 3 6-1a9 9 0 1 0-4-2Z M8 11h.1m4 0h.1m4 0h.1',
  background: 'M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8 M10 20q2 3 4 0',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3Z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  capture: 'M8 4H3v5m13-5h5v5M3 15v5h5m13-5v5h-5 M2 12h20',
  intents: 'M12 5H4v15h15v-8 M10 14 21 3m-7 0h7v7',
  heartbeat: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
}

const ToolIcon = ({ name }: { name: keyof typeof paths }) => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d={paths[name]} />
  </svg>
)

async function checkCombination(folderId: string, signal: AbortSignal) {
  const code = 'const r = await tools.linux_run({lang:"python",code:"print(6*7)"}); return Number(r.output)+1'
  const test = await runCodeMode({ type: 'tool_use', name: 'code_mode', id: 'test', input: { code } },
    [sandboxTool], async (call) => {
      const { receipt } = await runSandbox(call, { folderId, sessionId: '', messages: [], load: async () => undefined, signal })
      return { type: 'tool_result', tool_use_id: call.id, content: receipt }
    }, signal)
  return !test.is_error && test.content === '43'
}

export const PhoneToolsSettings = () => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const bridge = getPhoneBridge()
  const [state, setState] = useState(readPhoneTools)
  const [sandbox, setSandbox] = useState(sandboxState)
  const [network, setNetwork] = useState(sandboxNetwork)
  const [diagnosis, setDiagnosis] = useState<string[]>([])
  const toolSearch = useSettings((state) => state.toolSearch)
  const codeMode = useSettings((state) => state.codeMode)
  const folderId = useChatStore((state) => state.activeFolderId)
  useEffect(() => { setDiagnosis([]) }, [folderId])
  const [check, setCheck] = useState<'running' | 'passed' | 'failed' | 'combining' | 'combined' | 'combineFailed' | null>(null)
  const testing = check === 'running' || check === 'combining'
  useEffect(() => {
    if (check !== 'running' && check !== 'combining') { return }
    const controller = new AbortController()
    const complete = (ok: boolean) => {
      if (controller.signal.aborted) { return }
      if (check === 'combining') { setCheck(ok ? 'combined' : 'combineFailed') }
      else { setCheck(ok ? 'passed' : 'failed') }
    }
    const run = check === 'combining' ? checkCombination : checkSandbox
    void run(folderId, controller.signal).then(complete, () => complete(false))
    return () => controller.abort()
  }, [check, folderId])
  const [draft, setDraft] = useState<HeartbeatSchedule | null>(null)
  const [feedback, setFeedback] = useState('')
  const [guide, setGuide] = useState(false)
  const schedule: HeartbeatSchedule = draft ?? {
    mode: state.mode,
    value: state.value,
    task: state.task,
    sessionId: state.sessionId || activeId || '',
  }
  const validSession = sessions.some(({ id }) => id === schedule.sessionId)
  const usesSeconds = isHeartbeatDuration(schedule.mode)

  useEffect(() => {
    const refresh = () => {
      setState(readPhoneTools())
      setSandbox(sandboxState())
      setNetwork(sandboxNetwork())
    }
    const timer = bridge ? window.setInterval(refresh, 1_500) : undefined
    window.addEventListener(phoneSettingsChangeEvent, refresh)
    window.addEventListener('storage', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener(phoneSettingsChangeEvent, refresh)
      window.removeEventListener('storage', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [bridge])

  const toggle = (feature: PhoneFeature, enabled: boolean) => {
    const saved = setPhoneFeature(feature, enabled)
    if (feature === 'heartbeat') {
      setDraft(null)
    }
    setFeedback(saved ? '' : t('phoneSettingsSaveFailed'))
    setState(readPhoneTools())
  }

  const save = (value: HeartbeatSchedule) => {
    const error = savePhoneSchedule(value)
    setFeedback(error ?? t('phoneSettingsSaveFailed'))
    if (error === '') {
      setFeedback(t(bridge ? 'phoneHeartbeatSaved' : 'phoneHeartbeatSavedLocally'))
      setDraft(null)
    }
    setState(readPhoneTools())
  }

  const feature = (id: Exclude<PhoneFeature, 'ocr'>, title: string, hint: string) => (
    <label className={styles.feature}>
      <ToolIcon name={id} />
      <span>
        {title}
        <small>{hint}</small>
      </span>
      <input
        className={settings.compactSwitch}
        type="checkbox"
        aria-label={title}
        checked={state[id]}
        onChange={(e) => toggle(id, e.target.checked)}
      />
    </label>
  )

  return (
    <div className={styles.tools}>
      {(window.AndroidFloatingChat || bridge) && (
        <SettingsList>
          {window.AndroidFloatingChat && (
            <SettingsRow
              title={t('floatingChatOpen')}
              icon={<ToolIcon name="floating" />}
              onClick={() => window.AndroidFloatingChat?.open()}
            />
          )}
          {bridge && (
            <SettingsRow
              icon={<ToolIcon name="background" />}
              title={t(
                bridge.openBackgroundSettings ? 'replyGuideTitle' : 'phoneHeartbeatNotifications'
              )}
              onClick={() =>
                bridge.openBackgroundSettings ? setGuide(true) : bridge.requestNotifications()
              }
            />
          )}
        </SettingsList>
      )}
      {guide && <BackgroundReplyGuide onClose={() => setGuide(false)} />}
      {!bridge && <p>{t('phoneBrowserSettingsNote')}</p>}
      <h3>{t('phoneAccess')}</h3>
      <SettingsList>
        <section>
          <label className={styles.feature}>
            <ToolIcon name="discovery" />
            <span>
              {t('toolSearchSetting')}
              <small>{t('toolSearchHint')}</small>
            </span>
            <input className={settings.compactSwitch} type="checkbox" aria-label={t('toolSearchSetting')}
              checked={toolSearch} onChange={(e) => setToolSearch(e.target.checked)} />
          </label>
        </section>
        <section>
          <label className={styles.feature}>
            <ToolIcon name="code" />
            <span>
              {t('codeModeSetting')}
              <small>{t('codeModeHint')}</small>
            </span>
            <input className={settings.compactSwitch} type="checkbox" aria-label={t('codeModeSetting')}
              checked={codeMode} onChange={(e) => { setCheck(null); setCodeMode(e.target.checked) }} />
          </label>
        </section>
        {window.AndroidSandbox && (
          <section>
            <label className={styles.feature}>
              <ToolIcon name="sandbox" />
              <span>
                {t('phoneSandbox')}
                <small>{t(sandbox === 'missing' ? 'phoneSandboxMissing' : 'phoneSandboxDescription')}</small>
              </span>
              <input
                className={settings.compactSwitch}
                type="checkbox"
                aria-label={t('phoneSandbox')}
                checked={sandbox === 'on'}
                disabled={sandbox === 'missing'}
                onChange={(e) => {
                  setFeedback(enableSandbox(e.target.checked) ? '' : t('phoneSettingsSaveFailed'))
                  setCheck(null)
                  setSandbox(sandboxState())
                  setNetwork(sandboxNetwork())
                }}
              />
            </label>
            {sandbox === 'on' && (
              <label className={styles.feature}>
                <ToolIcon name="sandbox" />
                <span>
                  {t('sandboxNetwork')}
                  <small>{t(network === 'missing' ? 'sandboxUpdate' : 'sandboxNetworkDescription')}</small>
                </span>
                <input className={settings.compactSwitch} type="checkbox" aria-label={t('sandboxNetwork')}
                  checked={network === 'on'} disabled={network === 'missing' || testing}
                  onChange={event => {
                    setFeedback(enableSandboxNetwork(event.target.checked) ? '' : t('phoneSettingsSaveFailed'))
                    setNetwork(sandboxNetwork())
                    setCheck(null)
                  }} />
              </label>
            )}
            {sandbox === 'on' && (
              <div className={styles.actions}>
                <Button variant="outlined" size="s" onClick={() => setCheck(testing ? null : 'running')}>
                  {t(testing ? 'sandboxStop' : 'sandboxTest')}
                </Button>
                {codeMode && !testing && (
                  <Button variant="outlined" size="s" onClick={() => setCheck('combining')}>{t('codeModeTest')}</Button>
                )}
                {!testing && <Button variant="outlined" size="s" onClick={async () => {
                  setDiagnosis([t('sandboxInspectLoading')])
                  try {
                    const rows = await sandboxDiagnostics(folderId, sessions)
                    if (useChatStore.getState().activeFolderId === folderId) { setDiagnosis(rows) }
                  } catch { setDiagnosis([t('chatFilesLoadError')]) }
                }}>{t('sandboxInspect')}</Button>}
                {diagnosis.map((line, index) => <span role="status" key={index} style={{ whiteSpace: 'pre-line' }}>{line}</span>)}
                {check && <span role="status">{t(check === 'running' ? 'sandboxRunning'
                  : check === 'combining' ? 'codeModeRunning' : check === 'combined' ? 'codeModePassed'
                  : check === 'combineFailed' ? 'codeModeFailed'
                  : check === 'passed' ? 'sandboxPassed' : 'sandboxFailed')}</span>}
              </div>
            )}
          </section>
        )}
        {bridge?.requestCameraPermission && (
          <section>
            {feature('camera', t('phoneCamera'), t('phoneCameraDescription'))}
            {state.camera &&
              (state.cameraAuthorized ? (
                <span role="status">{t('phoneCameraAuthorized')}</span>
              ) : (
                <div className={styles.actions}>
                  <Button variant="outlined" size="s" onClick={requestPhoneCameraPermission}>
                    {t('phoneCameraAuthorize')}
                  </Button>
                </div>
              ))}
          </section>
        )}
        <section>{feature('intents', t('phoneIntents'), t('phoneIntentDescription'))}</section>
        <section>
          {feature('capture', t('phoneScreenCapture'), t('phoneScreenDescription'))}
          {bridge && state.capture && state.captureMessage ? (
            <p role="status">{state.captureMessage}</p>
          ) : null}
          {bridge && state.capture ? (
            <div className={styles.actions}>
              <Button
                variant="outlined"
                size="s"
                onClick={() => {
                  if (state.captureActive) {
                    bridge.stopCapture()
                  } else {
                    bridge.startCapture()
                  }
                }}
              >
                {t(state.captureActive ? 'phoneCaptureStop' : 'phoneCaptureAuthorize')}
              </Button>
              {state.captureActive ? <span role="status">{t('phoneCaptureActive')}</span> : null}
              {state.captureActive ? (
                <Button variant="outlined" size="s" onClick={openCapturePreview}>
                  {t('phoneCapturePreview')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </section>
      </SettingsList>
      <h3>{t('phoneAutomation')}</h3>
      <SettingsList>
        <section>
          {feature('heartbeat', t('phoneHeartbeat'), t('phoneHeartbeatSummary'))}
          {state.heartbeat ? (
            <div className={styles.schedule}>
              <label>
                {t('phoneHeartbeatMode')}{' '}
                <select
                  value={schedule.mode}
                  onChange={(event) => {
                    const mode = event.target.value as HeartbeatSchedule['mode']
                    const value = isHeartbeatDuration(mode) ? '60s' : mode === 'off' ? '' : '09:00'
                    setDraft({ ...schedule, mode, value })
                  }}
                >
                  <option value="off">{t('phoneHeartbeatOff')}</option>
                  <option value="interval">{t('phoneHeartbeatInterval')}</option>
                  <option value="after">{t('phoneHeartbeatAfter')}</option>
                  <option value="at">{t('phoneHeartbeatAt')}</option>
                  <option value="daily">{t('phoneHeartbeatDaily')}</option>
                </select>
              </label>
              {schedule.mode !== 'off' ? (
                <>
                  <label>
                    {t('phoneHeartbeatSession')}{' '}
                    <select
                      value={validSession ? schedule.sessionId : ''}
                      onChange={(event) => setDraft({ ...schedule, sessionId: event.target.value })}
                    >
                      <option value="">{t('phoneHeartbeatSelectSession')}</option>
                      {sessions.map(({ id, title }) => (
                        <option key={id} value={id}>
                          {title || t('newChat')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t(usesSeconds ? 'phoneHeartbeatSeconds' : 'phoneHeartbeatTime')}{' '}
                    <input
                      type={usesSeconds ? 'number' : 'time'}
                      min={usesSeconds ? 1 : undefined}
                      max={usesSeconds ? maxHeartbeatSeconds : undefined}
                      value={
                        usesSeconds && schedule.value
                          ? schedule.value.endsWith('s')
                            ? schedule.value.slice(0, -1)
                            : heartbeatSeconds(schedule.value)
                          : schedule.value
                      }
                      onChange={(event) => {
                        const value = event.target.value
                        setDraft({ ...schedule, value: usesSeconds && value ? value + 's' : value })
                      }}
                    />
                  </label>
                  <label>
                    {t('phoneHeartbeatTask')}
                    <textarea
                      rows={3}
                      maxLength={2000}
                      value={schedule.task}
                      onChange={(event) => setDraft({ ...schedule, task: event.target.value })}
                    />
                  </label>
                </>
              ) : null}
              <div className={styles.actions}>
                <Button
                  variant="outlined"
                  size="s"
                  disabled={
                    schedule.mode !== 'off' &&
                    (!validSession || !validHeartbeatTime(schedule.mode, schedule.value))
                  }
                  onClick={() => save(schedule)}
                >
                  {t('phoneHeartbeatSave')}
                </Button>
                {bridge?.canScheduleExactHeartbeat?.() === false ? (
                  <Button
                    variant="outlined"
                    size="s"
                    onClick={() => bridge.requestExactHeartbeat?.()}
                  >
                    {t('phoneHeartbeatExact')}
                  </Button>
                ) : null}
              </div>
              {state.nextAt > 0 ? (
                <p>{t('phoneHeartbeatNext', { time: new Date(state.nextAt).toLocaleString() })}</p>
              ) : null}
              {state.lastAt > 0 ? (
                <div>
                  <strong>
                    {t(state.lastFailed ? 'phoneHeartbeatLastFailed' : 'phoneHeartbeatLast', {
                      time: new Date(state.lastAt).toLocaleString(),
                    })}
                  </strong>
                  <p style={{ whiteSpace: 'pre-wrap' }}>
                    {state.lastResult || t('phoneHeartbeatQuiet')}
                  </p>
                </div>
              ) : null}
              <details>
                <summary>{t('phoneHeartbeatHelp')}</summary>
                <p>{t('phoneHeartbeatDescription')}</p>
                <p>{t('phoneHeartbeatToolHint')}</p>
              </details>
            </div>
          ) : null}
        </section>
      </SettingsList>
      {feedback ? <p role="status">{feedback}</p> : null}
      <h3>{t('phoneOcrParameters')}</h3>
      <OcrSettingsPanel
        state={state}
        activeId={activeId}
        sessions={sessions}
        refresh={() => setState(readPhoneTools())}
      />
    </div>
  )
}

const OcrSettingsPanel = ({
  state,
  activeId,
  sessions,
  refresh,
}: {
  state: PhoneToolsState
  activeId: string | null
  sessions: { id: string; title: string }[]
  refresh: () => void
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState<OcrSettings | null>(null)
  const [feedback, setFeedback] = useState('')
  const value: OcrSettings = draft ?? {
    ocrSessionId: sessions.some((session) => session.id === state.ocrSessionId)
      ? state.ocrSessionId
      : activeId || sessions[0]?.id || '',
    ocrIntervalSeconds: state.ocrIntervalSeconds,
    ocrBatchChars: state.ocrBatchChars,
    ocrWaitSeconds: state.ocrWaitSeconds,
    ocrChangePercent: state.ocrChangePercent,
  }
  const fields = [
    ['ocrIntervalSeconds', 'phoneOcrInterval', 1, 60],
    ['ocrBatchChars', 'phoneOcrChars', 50, 10000],
    ['ocrWaitSeconds', 'phoneOcrWait', 1, 120],
    ['ocrChangePercent', 'phoneOcrChange', 5, 100],
  ] as const
  const valid =
    sessions.some((session) => session.id === value.ocrSessionId) &&
    fields.every(
      ([key, , min, max]) => Number.isInteger(value[key]) && value[key] >= min && value[key] <= max
    )
  return (
    <section className={styles.ocr}>
      <p>{t('phoneOcrQuickHint')}</p>
      {fields.map(([key, label, min, max]) => (
        <label key={key}>
          {t(label)}{' '}
          <input
            type="number"
            min={min}
            max={max}
            step={1}
            value={Number.isFinite(value[key]) ? value[key] : ''}
            onChange={(event) =>
              setDraft({
                ...value,
                [key]: event.target.value === '' ? NaN : Number(event.target.value),
              })
            }
          />
        </label>
      ))}
      <div className={styles.actions}>
        <p>
          {t('phoneOcrCache', {
            count: state.ocrFrames,
            mb: (state.ocrBytes / 1024 / 1024).toFixed(1),
          })}
        </p>
        <Button
          variant="outlined"
          size="s"
          disabled={!valid}
          onClick={() => {
            const error = saveOcrSettings(value)
            setFeedback(error || t('phoneOcrSaved'))
            if (!error) {
              setDraft(null)
              refresh()
            }
          }}
        >
          {t('phoneOcrSave')}
        </Button>
      </div>
      {feedback ? <p role="status">{feedback}</p> : null}
      {state.ocrStatus ? <p role="status">{state.ocrStatus}</p> : null}
      {!state.capture || !state.captureActive ? <p>{t('phoneOcrNeedsCapture')}</p> : null}
      <details>
        <summary>{t('phoneOcrHelp')}</summary>
        <p>{t('phoneProviderNote')}</p>
        <p>{t('phoneOcrDescription')}</p>
      </details>
    </section>
  )
}
