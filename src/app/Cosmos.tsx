import clsx from 'clsx'
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import styles from './Cosmos.module.css'

/** Slow accretion light behind the new-chat screen. Decorative and never takes pointer input. */
export const Cosmos = () => (
  <div className={styles.cosmos} aria-hidden="true">
    <div className={styles.flow} />
    <div className={styles.counterFlow} />
    <div className={styles.grain} />
  </div>
)

type Ripple = { id: number; strong: boolean }
type Spark = { id: number; angle: number; dist: number; size: number }

/**
 * Gargantua-inspired interactive black hole:
 * - Multi-layered Keplerian plasma streams + top/bottom gravitational lensing + Einstein photon ring
 * - Pointer/touch 3D orbital tilt
 * - Tap or hold to spin up momentum & expand the black hole smoothly, with relativistic shockwaves & sparks
 */
export const BlackHole = ({ className }: { className?: string }) => {
  const hostRef = useRef<HTMLDivElement>(null)
  const [tilt, setTilt] = useState({ x: 0, y: 0, pullX: 0, pullY: 0 })
  const [holding, setHolding] = useState(false)
  const [ripples, setRipples] = useState<Ripple[]>([])
  const [sparks, setSparks] = useState<Spark[]>([])
  const [surge, setSurge] = useState({ scale: 1, spinDeg: 0, glow: 0 })

  const stateRef = useRef({
    holding: false,
    energy: 0, // 0..1 controls expansion & glow
    velocity: 0, // extra deg/sec spin surge
    spinDeg: 0,
    lastTime: 0,
    raf: 0,
  })
  const holdStartRef = useRef(0)
  const nextIdRef = useRef(0)

  const spawnEffects = (strong: boolean) => {
    const id = ++nextIdRef.current
    setRipples((current) => [...current.slice(-3), { id, strong }])
    window.setTimeout(() => {
      setRipples((current) => current.filter((item) => item.id !== id))
    }, 1050)

    const count = strong ? 12 : 7
    const batch: Spark[] = Array.from({ length: count }, (_, index) => ({
      id: ++nextIdRef.current,
      angle: (360 / count) * index + Math.random() * 26,
      dist: (strong ? 125 : 95) + Math.random() * 38,
      size: strong ? 3.5 + Math.random() * 2.5 : 2.2 + Math.random() * 2,
    }))
    setSparks((current) => [...current.slice(-16), ...batch])
    const batchIds = new Set(batch.map((item) => item.id))
    window.setTimeout(() => {
      setSparks((current) => current.filter((item) => !batchIds.has(item.id)))
    }, 950)
  }

  const startLoop = () => {
    const s = stateRef.current
    if (s.raf) {
      return
    }
    s.lastTime = performance.now()
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - s.lastTime) / 1000)
      s.lastTime = now

      if (s.holding) {
        // Holding ramps up energy & spin smoothly, making Gargantua swell and accelerate
        s.energy = Math.min(1, s.energy + dt * 0.95)
        s.velocity = Math.min(340, s.velocity + dt * 420)
      } else {
        // Smooth exponential decay back to tranquil orbit
        s.energy = Math.max(0, s.energy * Math.exp(-dt * 1.35))
        s.velocity = Math.max(0, s.velocity * Math.exp(-dt * 1.65))
      }

      s.spinDeg = (s.spinDeg + s.velocity * dt) % 36000

      setSurge({
        scale: 1 + s.energy * 0.32,
        spinDeg: s.spinDeg,
        glow: s.energy,
      })

      if (s.holding || s.energy > 0.004 || s.velocity > 0.8) {
        s.raf = requestAnimationFrame(step)
      } else {
        s.energy = 0
        s.velocity = 0
        s.raf = 0
        setSurge({ scale: 1, spinDeg: s.spinDeg, glow: 0 })
      }
    }
    s.raf = requestAnimationFrame(step)
  }

  useEffect(() => () => {
    if (stateRef.current.raf) {
      cancelAnimationFrame(stateRef.current.raf)
    }
  }, [])

  const updatePointerTilt = (event: PointerEvent<HTMLDivElement>) => {
    const box = hostRef.current?.getBoundingClientRect()
    if (!box || box.width === 0 || box.height === 0) {
      return
    }
    const nx = ((event.clientX - box.left) / box.width - 0.5) * 2
    const ny = ((event.clientY - box.top) / box.height - 0.5) * 2
    const clampedX = Math.max(-1, Math.min(1, nx))
    const clampedY = Math.max(-1, Math.min(1, ny))
    setTilt({
      x: clampedY * -12,
      y: clampedX * 15,
      pullX: clampedX * 8,
      pullY: clampedY * 6,
    })
  }

  const resetPointer = () => {
    setTilt({ x: 0, y: 0, pullX: 0, pullY: 0 })
    if (stateRef.current.holding) {
      stateRef.current.holding = false
      setHolding(false)
    }
  }

  const interactiveStyle = {
    '--bh-tilt-x': `${tilt.x.toFixed(1)}deg`,
    '--bh-tilt-y': `${tilt.y.toFixed(1)}deg`,
    '--bh-pull-x': `${tilt.pullX.toFixed(1)}px`,
    '--bh-pull-y': `${tilt.pullY.toFixed(1)}px`,
    '--bh-surge-scale': surge.scale.toFixed(4),
    '--bh-surge-rot': `${surge.spinDeg.toFixed(1)}deg`,
    '--bh-surge-glow': surge.glow.toFixed(3),
  } as CSSProperties

  return (
    <div
      ref={hostRef}
      className={clsx(styles.hole, holding && styles.holding, className)}
      style={interactiveStyle}
      role="presentation"
      onPointerMove={updatePointerTilt}
      onPointerLeave={resetPointer}
      onPointerDown={(event) => {
        updatePointerTilt(event)
        holdStartRef.current = performance.now()
        stateRef.current.holding = true
        // Immediate impulse so even quick taps visibly spin & expand
        stateRef.current.energy = Math.min(1, stateRef.current.energy + 0.34)
        stateRef.current.velocity = Math.min(340, stateRef.current.velocity + 170)
        setHolding(true)
        startLoop()
      }}
      onPointerUp={() => {
        const heldMs = performance.now() - holdStartRef.current
        stateRef.current.holding = false
        setHolding(false)
        spawnEffects(heldMs >= 260 || stateRef.current.energy > 0.65)
        startLoop()
      }}
      onPointerCancel={() => {
        stateRef.current.holding = false
        setHolding(false)
      }}
    >
      <div className={styles.stage}>
        <div className={styles.halo} />
        {ripples.map((ripple) => (
          <span
            key={ripple.id}
            className={clsx(styles.ripple, ripple.strong && styles.rippleStrong)}
            aria-hidden="true"
          />
        ))}
        {sparks.map((spark) => (
          <span
            key={spark.id}
            className={styles.spark}
            style={{
              '--spark-angle': `${spark.angle.toFixed(1)}deg`,
              '--spark-dist': `${spark.dist.toFixed(0)}px`,
              '--spark-size': `${spark.size.toFixed(1)}px`,
            } as CSSProperties}
            aria-hidden="true"
          />
        ))}

        {/* Far half of the Keplerian accretion disk (behind the shadow) */}
        <div className={clsx(styles.disk, styles.far)}>
          <div className={styles.diskRotor}>
            <i className={styles.plasmaOuter} />
            <i className={styles.plasmaMid} />
            <i className={styles.plasmaInner} />
          </div>
        </div>

        {/* Gravitational lensing: light from the far disk bent BOTH over the top and under the bottom */}
        <div className={styles.lensTop}>
          <div className={styles.lensRotor}>
            <i />
            <i />
          </div>
        </div>
        <div className={styles.lensBottom}>
          <div className={styles.lensRotor}>
            <i />
          </div>
        </div>

        {/* Event horizon shadow + razor-sharp Einstein photon ring */}
        <div className={styles.horizon}>
          <span className={styles.photonRing} aria-hidden="true" />
        </div>

        {/* Near half of the Keplerian accretion disk (crossing in front of the shadow) */}
        <div className={clsx(styles.disk, styles.near)}>
          <div className={styles.diskRotor}>
            <i className={styles.plasmaOuter} />
            <i className={styles.plasmaMid} />
            <i className={styles.plasmaInner} />
          </div>
        </div>
      </div>
    </div>
  )
}
