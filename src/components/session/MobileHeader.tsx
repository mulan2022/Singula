import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { AppSectionToggle } from '../code/AppSectionToggle.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：左侧菜单打开侧边栏，中间切换聊天与 Code；会话页保留悬浮球与新对话按钮 */
export const MobileHeader = ({ title }: { title?: string }) => {
  const t = useTranslate()
  return (
    <div className={styles.header}>
      <IconButton
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        aria-label={t('expandSiderbarButton')}
        onClick={openMobileSider}
      />
      <div className={styles.title} data-testid="mobile-title">
        <AppSectionToggle className={styles.sectionToggle} />
      </div>
      {title === undefined ? null : (
        <>
          {window.AndroidFloatingChat ? (
            <button type="button" className={styles.floating} onClick={() => window.AndroidFloatingChat?.open()}>
              {t('floatingChatOpen')}
            </button>
          ) : null}
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={newChat}
          />
        </>
      )}
    </div>
  )
}
