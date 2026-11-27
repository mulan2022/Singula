import { useIsMobile } from '../../app/viewport.js'
import { BlackHole } from '../../app/Cosmos.js'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { welcomeLine } from '../../i18n/welcome.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './Welcome.module.css'

/** 新对话：深空卡冈图雅背景 + 问候语 + 输入框。桌面端居中；移动端输入框吸底 */
export const Welcome = ({ compact = false }: { compact?: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  return (
    <div className={clsx(styles.container, !compact && styles.spaceContainer)}>
      {compact ? null : <BlackHole variant="hero" className={styles.backdrop} />}
      {isMobile && !compact ? (
        <div className={styles.headerLayer}>
          <MobileHeader />
        </div>
      ) : null}
      <div className={clsx(styles.welcome, compact && styles.compact)}>
        {compact ? null : (
          <div className={styles.hero}>
            <div className={styles.greeting}>{welcomeLine}</div>
          </div>
        )}
        <div className={styles.composerLayer}>
          <ChatInput sessionId={null} compact={compact} />
          {isMobile && !compact ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
        </div>
      </div>
    </div>
  )
}
