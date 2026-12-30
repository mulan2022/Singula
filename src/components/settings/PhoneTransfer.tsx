import { useEffect, useRef, useState } from 'react'
import { renderSVG } from 'uqr'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { sendPhoneData, receivePhoneData } from '../../services/chat/phoneTransfer.js'
import { switchFolder, useChatStore, withPhoneTransfer } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { closeSettings } from './settingsDialogState.js'

declare global {
  interface Window {
    AndroidChatTransfer?: { call(token: string, action: string, arg: string): string }
  }
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const errors = {
  network: 'moveNoNetwork', connect: 'moveNoConnection', tls: 'moveSecureFailed',
  expired: 'moveExpired', lost: 'moveDisconnected',
} as const
const failureSteps: TranslationKey[] = ['moveFailed', 'moveCameraFailed', 'moveUnconfirmed', ...Object.values(errors)]
const native = (op: string, value = '') => {
  const result = window.AndroidChatTransfer?.call(window.__singulaHistory ?? '', op, value)
  if (result?.startsWith('failed:')) { throw new Error(result.slice(7)) }
  if (result === undefined || result === '!' || result === 'failed') { throw new Error('Transfer failed') }
  return result
}

async function scan(video: HTMLVideoElement, signal: AbortSignal) {
  // jsQR ships a CommonJS function with an ES default-export declaration.
  const jsQR = (await import('jsqr')).default as unknown as typeof import('jsqr').default
  signal.throwIfAborted()
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  })
  const stop = () => stream.getTracks().forEach(track => track.stop())
  signal.addEventListener('abort', stop)
  try {
    signal.throwIfAborted()
    video.srcObject = stream
    await video.play()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) { throw new Error('Canvas unavailable') }
    canvas.width = canvas.height = 640
    while (!signal.aborted && !document.hidden) {
      const w = video.videoWidth
      const h = video.videoHeight
      const size = Math.min(w, h)
      if (size && video.readyState >= 2) {
        ctx.drawImage(video, (w - size) / 2, (h - size) / 2, size, size, 0, 0, 640, 640)
        const result = jsQR(ctx.getImageData(0, 0, 640, 640).data, 640, 640, { inversionAttempts: 'dontInvert' })
        if (result?.data.startsWith('sgchat1|')) { return result.data }
      }
      await delay(160)
    }
    throw new Error('Scan stopped')
  } finally {
    stop()
    signal.removeEventListener('abort', stop)
    video.srcObject = null
  }
}

export const PhoneTransfer = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const video = useRef<HTMLVideoElement>(null)
  const operation = useRef<AbortController>()
  const [api, setApi] = useState(false)
  const [step, setStep] = useState<TranslationKey>('moveIntro')
  const [code, setCode] = useState('')
  const [qr, setQr] = useState('')
  const [alternate, setAlternate] = useState(false)
  const [wifi, setWifi] = useState(false)
  const [progress, setProgress] = useState({ count: 0, total: 0 })
  const [result, setResult] = useState({ sessions: 0, count: 0, active: '' })
  const busy = useChatStore(s => !!Object.keys(s.streaming).length || !!Object.keys(s.compacting).length)

  const cancel = () => {
    operation.current?.abort()
    operation.current = undefined
    window.AndroidChatTransfer?.call(window.__singulaHistory ?? '', 'cancel', '')
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden && operation.current) {
        cancel()
        setStep('moveFailed')
      }
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      cancel()
    }
  }, [])

  const run = async (sender: boolean, useWifi = false) => {
    if (operation.current) { return }
    const controller = new AbortController()
    operation.current = controller
    setProgress({ count: 0, total: 0 })
    setWifi(useWifi)
    setAlternate(false)
    const { signal } = controller
    const call = (op: string, arg?: string) => {
      signal.throwIfAborted()
      return native(op, arg)
    }
    const exchange = async (op: string, arg?: string) => {
      for (;;) {
        const part = call(op, arg)
        if (part) { return part }
        await delay(12)
      }
    }
    const update = (count: number, total: number) => setProgress({ count, total })
    let failure: TranslationKey = 'moveFailed'
    let onlyApi = api
    try {
      if (sender) {
        call('start', (api ? 'api' : 'all') + (useWifi ? '-wifi' : ''))
      } else {
        setStep('moveScan')
        failure = 'moveCameraFailed'
        call('scan')
        if (!video.current) { throw new Error('Camera view unavailable') }
        const invitation = await scan(video.current, signal)
        failure = 'moveFailed'
        onlyApi = invitation.endsWith('|api')
        setApi(onlyApi)
        call('connect', invitation)
      }
      setStep('moveConnecting')
      for (;;) {
        const state = call('status')
        if (state.startsWith('qr:')) {
          setQr(state.slice(3))
          setAlternate(call('alternate') === 'yes')
          setStep('moveQr')
        } else if (state.startsWith('check:') || state.startsWith('wait:')) {
          setQr('')
          setCode(state.split(':')[1])
          setStep(sender ? 'moveVerify' : 'moveWait')
        } else if (state === 'sending' || state === 'receiving') {
          break
        }
        await delay(120)
      }
      setStep('moveProgress')
      if (sender) {
        const sent = await withPhoneTransfer(() => sendPhoneData(onlyApi, async part => {
          await exchange('send', part)
        }, update))
        setResult({ ...sent, active: '' })
      } else {
        const saved = await withPhoneTransfer(() =>
          receivePhoneData(onlyApi, () => exchange('pull'), update, t('moveSuffix')))
        useChatStore.setState(s => ({ folders: [...s.folders, ...saved.folders] }))
        setResult({ count: saved.count, sessions: saved.sessions, active: saved.active })
        // The local commit is final even when the peer disconnects before the receipt arrives.
        try {
          call('commit')
          while (call('status') !== 'done') { await delay(50) }
        } catch { /* The receiver can still open the new folders. */ }
        setStep('moveReceived')
        return
      }
      failure = 'moveUnconfirmed'
      while (call('status') !== 'done') { await delay(100) }
      setStep('moveSent')
    } catch (error) {
      if (!signal.aborted) {
        const reason = error instanceof Error ? error.message : ''
        setStep(failure === 'moveFailed' && Object.hasOwn(errors, reason)
          ? errors[reason as keyof typeof errors] : failure)
      }
    } finally {
      if (operation.current === controller) { setQr(''); setCode(''); cancel() }
    }
  }

  const close = () => { cancel(); onClose() }
  const intro = step === 'moveIntro'
  const failed = failureSteps.includes(step)
  const done = step === 'moveReceived' || step === 'moveSent'
  const square = { width: 'min(100%, 36vh)', aspectRatio: '1', borderRadius: 14, margin: '0 auto' }
  return (
    <Modal title={t('moveTitle')} onClose={close} closable>
      <div style={{ display: 'grid', gap: 14, maxHeight: '70dvh', overflowY: 'auto' }}>
        <video ref={video} muted playsInline style={{ ...square, objectFit: 'cover', display: step === 'moveScan' ? 'block' : 'none' }} />
        {step === 'moveQr' && <img alt={t('moveTitle')} style={square}
          src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderSVG(qr, { border: 4, ecc: 'M' }))} />}
        {(step === 'moveVerify' || step === 'moveWait') &&
          <strong style={{ fontSize: 30, lineHeight: '44px', letterSpacing: 6, textAlign: 'center' }}>{code}</strong>}
        <div role={failed ? 'alert' : 'status'}>
          {t(step === 'moveProgress' && !progress.total ? 'moveConfig' : step, done ? result : progress)}
        </div>
        {step === 'moveQr' && <>
          <span>{t('moveAddress', { ip: qr.split('|')[1] })}</span>
          {alternate && <Button block size="s" variant="outlined" onClick={() => {
            cancel()
            void run(true, !wifi)
          }}>{t(wifi ? 'moveUseHotspot' : 'moveUseWifi')}</Button>}
        </>}
        {intro ? <>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={api} onChange={e => setApi(e.target.checked)} />
            {t('moveOnlyApi')}
          </label>
          {busy && <span>{t('moveBusy')}</span>}
          <Button block disabled={busy} onClick={() => void run(true)}>{t('moveOld')}</Button>
          <Button block variant="outlined" disabled={busy} onClick={() => void run(false)}>{t('moveNew')}</Button>
        </> : null}
        {step === 'moveProgress' && progress.total > 0 &&
          <progress style={{ width: '100%' }} max={progress.total} value={progress.count} />}
        {(step === 'moveVerify' || step === 'moveWait') && <span>{t(api ? 'moveApiScope' : 'moveAllScope')}</span>}
        {step === 'moveVerify' && <Button block onClick={() => {
          try { native('approve') } catch { cancel(); setStep('moveFailed') }
        }}>{t('moveApprove')}</Button>}
        {failed && <Button block onClick={() => setStep('moveIntro')}>{t('moveRetry')}</Button>}
        {step === 'moveReceived' && <Button block onClick={() => {
          close()
          closeSettings()
          void switchFolder(result.active)
        }}>{t('moveOpen')}</Button>}
        {!intro && <Button block variant="outlined" onClick={close}>{t(done || failed ? 'close' : 'cancel')}</Button>}
      </div>
    </Modal>
  )
}
