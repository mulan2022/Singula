import { useTranslate } from '../../src/i18n/index.js'
import { openMobileSider } from '../../src/components/sider/mobileSiderState.js'
import { IconMenuOutline20 } from '../../src/components/base/icons.js'

export const MobileHeader = () => {
  const t = useTranslate()
  return <header className="code-head">
    <button aria-label={t('expandSiderbarButton')} onClick={openMobileSider}><IconMenuOutline20 /></button>
    <strong>Singula Code</strong>
  </header>
}
