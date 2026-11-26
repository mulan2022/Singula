import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { setAppSection, useAppSection, type AppSection } from '../../services/code/appSection.js'
import styles from './AppSectionToggle.module.css'

export const AppSectionToggle = ({
  idPrefix = '',
  className,
  onChange,
}: {
  idPrefix?: string
  className?: string
  onChange?: (section: AppSection) => void
}) => {
  const t = useTranslate()
  const active = useAppSection((state) => state.active)
  const select = (section: AppSection) => {
    setAppSection(section)
    onChange?.(section)
  }

  return (
    <div
      className={clsx(styles.toggle, className)}
      role="tablist"
      aria-label={t('appSections')}
      data-testid="app-section-toggle"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') { return }
        event.preventDefault()
        const next = active === 'chat' ? 'code' : 'chat'
        select(next)
        document.getElementById(idPrefix + next + '-tab')?.focus()
      }}
    >
      {(['chat', 'code'] as const).map((section) => (
        <button
          id={idPrefix + section + '-tab'}
          key={section}
          type="button"
          role="tab"
          aria-selected={active === section}
          aria-controls={section + '-panel'}
          tabIndex={active === section ? 0 : -1}
          className={clsx(styles.option, active === section && styles.selected)}
          onClick={() => select(section)}
        >
          {t(section === 'chat' ? 'chatTab' : 'codeTab')}
        </button>
      ))}
    </div>
  )
}
