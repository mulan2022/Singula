import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './Settings.module.css'

// Permissions belong to the app on this device, not to a chat folder.
const seenKey = 'singula:background-reply-guide:v1'

export const needsReplyGuide = () => {
  if (!window.AndroidPhoneTools?.openBackgroundSettings) { return false }
  try { return !localStorage.getItem(seenKey) }
  catch { return false }
}

export const BackgroundReplyGuide = ({ firstLaunch, onClose }: { firstLaunch?: boolean; onClose: () => void }) => {
  const t = useTranslate()
  const bridge = window.AndroidPhoneTools
  const [notified, setNotified] = useState(() => !!bridge?.replyNotificationsEnabled?.())
  const [visited, setVisited] = useState(false)
  useEffect(() => {
    const refresh = () => setNotified(!!bridge?.replyNotificationsEnabled?.())
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [bridge])
  const close = () => {
    if (firstLaunch) {
      try { localStorage.setItem(seenKey, '1') } catch { /* Keep chat accessible. */ }
    }
    onClose()
  }
  return (
    <Modal title={t('replyGuideTitle')} onClose={close} closable className={styles.replyGuide} mainClassName={styles.replyGuideBody}
      footer={<Button block size="m" variant={visited || !firstLaunch ? 'primary' : 'outlined'} onClick={close}>
        {t(visited || !firstLaunch ? 'replyGuideDone' : 'replyGuideLater')}
      </Button>}>
      <p>{t('replyGuideIntro')}</p>
      <section>
        <strong>{t('phoneHeartbeatNotifications')}</strong>
        <p>{t('replyGuideNotificationHint')}</p>
        <Button size="s" variant="outlined" onClick={() => {
          setVisited(true)
          bridge?.requestNotifications()
        }}>{t(notified ? 'replyGuideNotificationsOn' : 'replyGuideNotify')}</Button>
      </section>
      <section>
        <strong>{t('replyGuideBattery')}</strong>
        <p>{t('replyGuideBatteryHint')}</p>
        <Button size="s" variant="outlined" onClick={() => {
          setVisited(true)
          bridge?.openBackgroundSettings?.()
        }}>{t('replyGuideSettings')}</Button>
      </section>
      {firstLaunch && <p>{t('replyGuideReopen')}</p>}
    </Modal>
  )
}
