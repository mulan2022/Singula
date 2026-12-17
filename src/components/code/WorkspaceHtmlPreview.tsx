import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { registerAndroidHtmlPreview } from '../../services/code/androidCode.js'
import { Button } from '../base/Button.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './WorkspaceHtmlPreview.module.css'

let previewSeq = 0
// The dedicated Code WebView exposes a native pairing bridge. Untrusted
// workspace documents can render there, but must never execute scripts.
const sandbox = document.documentElement.dataset.singula === 'code' ? '' : 'allow-scripts allow-pointer-lock allow-forms'

const wrapPreviewDocument = (source: string, isSvg: boolean) => {
  if (!isSvg) { return source }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
html, body { margin: 0; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; background: #0b0d14; overflow: auto; }
svg { max-width: 100%; max-height: 100%; }
</style>
</head>
<body>${source}</body>
</html>`
}

export const WorkspaceHtmlPreview = ({
  html,
  name,
  isSvg = false,
}: {
  html: string
  name: string
  isSvg?: boolean
}) => {
  const t = useTranslate()
  const [fullscreen, setFullscreen] = useState(false)

  const documentHtml = useMemo(() => wrapPreviewDocument(html, isSvg), [html, isSvg])
  const previewSrc = useMemo(() => {
    previewSeq += 1
    return registerAndroidHtmlPreview(`p-${Date.now()}-${previewSeq}`, documentHtml)
  }, [documentHtml])

  const frameProps = previewSrc
    ? { src: previewSrc }
    : { srcDoc: documentHtml }

  if (fullscreen) {
    return (
      <div className={styles.fullscreenBackdrop} role="dialog" aria-modal="true" aria-label={name}>
        <div className={styles.fullscreenBar}>
          <strong className={styles.fullscreenTitle}>{name}</strong>
          <Button variant="outlined" size="s" data-exit-html="" onClick={() => setFullscreen(false)}>
            <IconCloseOutline16 />
            {t('gatewayExitFullscreen')}
          </Button>
        </div>
        <iframe
          {...frameProps}
          title={name}
          className={styles.fullscreenFrame}
          sandbox={sandbox}
          allow="fullscreen; xr-spatial-tracking"
        />
      </div>
    )
  }

  return (
    <div className={styles.wrap} data-testid="workspace-html-preview">
      <div className={styles.toolbar}>
        <span className={styles.hint}>{name}</span>
        <Button variant="outlined" size="s" onClick={() => setFullscreen(true)}>
          {t('gatewayFullscreen')}
        </Button>
      </div>
      <iframe
        {...frameProps}
        title={name}
        className={styles.frame}
        sandbox={sandbox}
        allow="fullscreen; xr-spatial-tracking"
      />
    </div>
  )
}
