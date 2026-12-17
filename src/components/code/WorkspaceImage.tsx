import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import styles from './GatewayPanel.module.css'

type Point = { x: number; y: number }
const fit = { x: 0, y: 0, zoom: 1 }
const limit = (value: number, size: number) => {
  const edge = Math.max(0, size / 2)
  return Math.max(-edge, Math.min(edge, value))
}

const gesture = (points: Map<number, Point>) => {
  const [a, b = a] = points.values()
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) }
}

export function WorkspaceImage({ src, name, full, expand, onError }: {
  onError?: () => void
  src: string
  name: string
  full: boolean
  expand: () => void
}) {
  const t = useTranslate()
  const image = useRef<HTMLImageElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const [view, setView] = useState(fit)

  useEffect(() => {
    const points = pointers.current
    const stage = image.current?.parentElement
    if (!full || !stage) { return }
    const resize = new ResizeObserver(() => setView(fit))
    resize.observe(stage)
    return () => {
      points.clear()
      resize.disconnect()
    }
  }, [full])

  // Points use the center of the fitted image as their origin. Keep the
  // part under the fingers stationary even as their midpoint moves.
  const move = (ratio: number, from: Point = fit, to: Point = fit) => {
    const img = image.current
    if (!img?.naturalWidth || !img.naturalHeight) { return }
    const w = img.clientWidth
    const h = img.clientHeight
    const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight)
    const width = img.naturalWidth * scale
    const height = img.naturalHeight * scale
    setView(prev => {
      const zoom = Math.min(16, Math.max(1, prev.zoom * ratio))
      const factor = zoom / prev.zoom
      return {
        zoom,
        x: limit(to.x + (prev.x - from.x) * factor, width * zoom - w),
        y: limit(to.y + (prev.y - from.y) * factor, height * zoom - h),
      }
    })
  }

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 }
  }
  if (!full) {
    return (
      <button type="button" data-image-open="" aria-label={t('gatewayFullscreen')}
        onClick={() => { setView(fit); expand() }}>
        <img className={styles.workspaceImage} src={src} alt={name} />
      </button>
    )
  }
  return (
    <>
      <div data-image-stage=""
        onPointerDown={event => {
          if (pointers.current.size >= 2) { return }
          event.currentTarget.setPointerCapture(event.pointerId)
          pointers.current.set(event.pointerId, point(event))
        }}
        onPointerMove={event => {
          const points = pointers.current
          if (!points.has(event.pointerId)) { return }
          const before = gesture(points)
          points.set(event.pointerId, point(event))
          const after = gesture(points)
          move(after.span / before.span, before, after)
        }}
        onLostPointerCapture={event => pointers.current.delete(event.pointerId)}
        onDoubleClick={() => view.zoom > 1 ? setView(fit) : move(2)}>
        <img ref={image} src={src} alt={name} draggable={false} onError={onError}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }} />
      </div>
      <div data-image-controls="">
        <Button variant="outlined" size="m" aria-label={t('gatewayZoomOut')} disabled={view.zoom <= 1}
          onClick={() => move(0.5)}>−</Button>
        <output>{Math.round(view.zoom * 100)}%</output>
        <Button variant="outlined" size="m" aria-label={t('gatewayZoomIn')} disabled={view.zoom >= 16}
          onClick={() => move(2)}>+</Button>
        <Button variant="outlined" size="m" onClick={() => setView(fit)}>{t('gatewayZoomFit')}</Button>
      </div>
    </>
  )
}
