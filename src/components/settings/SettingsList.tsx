import type { ReactNode } from 'react'
import { IconChevronRightOutline14 } from '../base/icons.js'
import styles from './Settings.module.css'

export const SettingsList = ({ children }: { children: ReactNode }) => (
  <div className={styles.pageList}>{children}</div>
)

export const SettingsRow = ({ title, icon, subtitle, value, onClick }: {
  title: string
  icon?: ReactNode
  subtitle?: string
  value?: string | number
  onClick: () => void
}) => (
  <button type="button" className={styles.pageRow} onClick={onClick} aria-label={title}>
    {icon && <span className={styles.pageIcon} aria-hidden>{icon}</span>}
    <span className={styles.pageText}>
      <span>{title}</span>
      {subtitle && <span className={styles.pageSub}>{subtitle}</span>}
    </span>
    {value !== undefined && <span className={styles.pageValue}>{value}</span>}
    <IconChevronRightOutline14 />
  </button>
)
