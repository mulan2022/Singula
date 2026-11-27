import clsx from 'clsx'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useCosmosAppearance } from './cosmosAppearance.js'
import styles from './Cosmos.module.css'

/** Slow accretion light behind chat views. Decorative and never takes pointer input. */
export const Cosmos = () => (
  <div className={styles.cosmos} aria-hidden="true">
    <div className={styles.flow} />
    <div className={styles.counterFlow} />
    <div className={styles.grain} />
  </div>
)

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

/**
 * Real-time Schwarzschild gravitational lensing raymarcher inspired by Interstellar's Gargantua:
 * - Null geodesic integration (Velocity Verlet) bending light over & under the event horizon
 * - Volumetric differentially-rotating FBM accretion plasma with relativistic Doppler beaming
 * - Sharp Einstein photon ring + gravitationally lensed deep-space starfield
 * - Portrait & landscape adaptive framing via min(uRes.x, uRes.y)
 */
const FRAG_SRC = `
precision highp float;

varying vec2 vUv;

uniform vec2 uRes;
uniform float uTime;
uniform float uCamDist;
uniform float uYaw;
uniform float uPitch;
uniform float uSpin;
uniform float uGlow;
uniform float uCenterY;
uniform vec3 uPrimary;
uniform vec3 uHighlight;
uniform vec3 uAccent;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.04 + vec2(13.7, 7.3);
    a *= 0.5;
  }
  return v;
}

vec3 sampleDisk(vec3 hit, vec3 rayDir, float t) {
  float r = length(hit.xz);
  if (r < 1.50 || r > 7.2) {
    return vec3(0.0);
  }

  // Smooth inner ISCO cutoff & long cinematic outer falloff
  float inner = smoothstep(1.52, 2.08, r);
  float outer = clamp(1.0 - smoothstep(2.4, 7.2, r), 0.0001, 1.0);
  float radial = inner * pow(outer, 1.45);

  // Differential Keplerian shear: inner plasma orbits faster than outer bands
  float ang = atan(hit.z, hit.x);
  float kepler = t * uSpin * 0.34 / pow(max(r, 1.0), 1.15);
  float logR = log(max(r, 1.0));

  // Seamless azimuthal sampling via cos/sin (zero seam at -pi/pi)
  float spiralA = ang + kepler + logR * 2.8;
  float spiralB = ang + kepler * 1.45 + logR * 4.6;
  vec2 uvA = vec2(cos(spiralA), sin(spiralA)) * (1.5 + logR * 1.15);
  vec2 uvB = vec2(cos(spiralB), sin(spiralB)) * (2.5 + logR * 1.9);

  float flow = fbm(uvA + vec2(logR * 2.2, -t * uSpin * 0.045));
  float detail = fbm(uvB - vec2(t * uSpin * 0.075, logR * 3.1));
  float rings = 0.58 + 0.42 * sin(r * 6.4 - flow * 3.2 - t * uSpin * 0.24);

  float filament = mix(flow, detail, 0.44) * rings;
  filament = smoothstep(0.10, 0.88, filament);
  float density = radial * (0.48 + 1.12 * filament);

  // Relativistic Doppler beaming: approaching side burns hotter & brighter
  vec3 tangent = normalize(vec3(-hit.z, 0.0, hit.x));
  float doppler = dot(tangent, normalize(rayDir));
  float beam = pow(clamp(1.0 + doppler * 0.42, 0.44, 1.66), 1.95);

  // Hot incandescent core -> warm primary body (clean separation from the orbiting cold-light arc)
  float heat = clamp((1.0 - smoothstep(1.55, 4.7, r)) * 0.86 + filament * 0.40 + max(doppler, 0.0) * 0.26, 0.0, 1.0);
  vec3 hotWhite = mix(uHighlight, vec3(1.0, 0.97, 0.92), 0.70);
  vec3 outerTint = uPrimary * 0.42;
  vec3 baseCol = mix(outerTint, uPrimary, smoothstep(0.06, 0.46, heat));
  baseCol = mix(baseCol, uHighlight, smoothstep(0.42, 0.76, heat));
  baseCol = mix(baseCol, hotWhite, smoothstep(0.74, 1.0, heat));

  // Distinct localized cold-light (uAccent) sector gliding smoothly around the ring
  float dAng = atan(sin(ang - t * uSpin * 0.28), cos(ang - t * uSpin * 0.28));
  float sector = exp(-dAng * dAng * 4.5);
  float rimZone = smoothstep(1.58, 2.45, r) * (1.0 - smoothstep(4.6, 6.8, r));
  float coldArc = clamp(sector * (0.42 + 0.58 * rimZone) * 0.92, 0.0, 0.92);
  vec3 coldCol = mix(uAccent, vec3(0.92, 0.97, 1.0), 0.18) * 1.15;
  baseCol = mix(baseCol, coldCol, coldArc);

  return baseCol * density * beam;
}

vec3 sampleStars(vec3 dir) {
  vec3 p = normalize(dir) * 115.0;
  vec3 cell = floor(p);
  vec3 f = fract(p) - 0.5;
  float h = hash13(cell);
  if (h < 0.986) {
    return vec3(0.0);
  }
  float d = length(f);
  float star = smoothstep(0.22, 0.02, d) * ((h - 0.986) / 0.014);
  vec3 tint = mix(vec3(0.76, 0.84, 1.0), vec3(1.0, 0.92, 0.82), fract(h * 173.1));
  return tint * star * 0.42;
}

vec3 acesToneMap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  float minDim = max(min(uRes.x, uRes.y), 1.0);
  vec2 frag = (vUv - vec2(0.5, 0.5 + uCenterY)) * (uRes / minDim);

  // Camera orbiting Gargantua at distance uCamDist
  float cy = cos(uYaw);
  float sy = sin(uYaw);
  float cp = cos(uPitch);
  float sp = sin(uPitch);

  vec3 ro = vec3(sy * cp, sp, cy * cp) * uCamDist;
  vec3 fwd = normalize(-ro);
  vec3 worldUp = vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(fwd, worldUp));
  vec3 up = cross(right, fwd);

  // Subtle cinematic roll so the accretion disk sits at an iconic slight diagonal
  float roll = -0.11;
  vec3 rRight = right * cos(roll) - up * sin(roll);
  vec3 rUp = right * sin(roll) + up * cos(roll);

  vec3 rd = normalize(rRight * frag.x + rUp * frag.y + fwd * 1.25);

  // Angular momentum squared h^2 = |r x d|^2 for exact Schwarzschild null geodesic
  vec3 L = cross(ro, rd);
  float h2 = dot(L, L);

  vec3 p = ro;
  vec3 d = rd;
  vec3 col = vec3(0.0);
  bool captured = false;

  for (int i = 0; i < 88; i++) {
    float r2 = dot(p, p);
    float r = sqrt(r2);

    if (r < 1.01) {
      captured = true;
      break;
    }
    if (r > 28.0 && dot(p, d) > 0.0) {
      break;
    }

    float dt = clamp((r - 0.92) * 0.11, 0.022, 0.52);

    // Velocity Verlet step along Schwarzschild geodesic: a = -1.5 * h^2 * p / r^5
    vec3 acc = -1.5 * h2 * p / (r2 * r2 * r);
    vec3 dHalf = d + acc * (0.5 * dt);
    vec3 pNext = p + dHalf * dt;

    // Equatorial plane crossing for razor-sharp primary & gravitationally lensed disk
    if (p.y * pNext.y <= 0.0) {
      float frac = p.y / (p.y - pNext.y);
      vec3 hit = mix(p, pNext, frac);
      // Softly attenuate grazing secondary crossings to keep the lower lensed arc silky
      float graze = smoothstep(0.02, 0.26, abs(d.y) + 0.08);
      col += sampleDisk(hit, d, uTime) * uGlow * (0.75 + 0.55 * graze);
    } else if (abs(p.y) < 0.30 && r > 1.52 && r < 6.8) {
      // Soft volumetric plasma glow around the midplane
      float slab = exp(-abs(p.y) * 8.5) * dt * 0.48;
      col += sampleDisk(vec3(p.x, 0.0, p.z), d, uTime) * slab * uGlow;
    }

    // Razor-thin Einstein photon ring with one distinct orbiting cold-light arc
    float ringCos = max(0.0, cos(atan(p.z, p.x) - uTime * uSpin * 0.28));
    float ringArc = pow(max(ringCos, 0.0001), 5.0);
    vec3 photonCol = mix(mix(uPrimary, uHighlight, 0.74), uAccent * 1.25, ringArc * 0.88);
    float photon = exp(-abs(r - 1.52) * 20.0) * (0.020 + 0.014 * ringArc) * uGlow;
    col += photonCol * photon;

    float r2Next = dot(pNext, pNext);
    float rNext = sqrt(r2Next);
    vec3 accNext = -1.5 * h2 * pNext / (r2Next * r2Next * rNext);
    d = normalize(d + 0.5 * (acc + accNext) * dt);
    p = pNext;
  }

  if (!captured) {
    col += sampleStars(d);
  }

  // ACES filmic tone mapping (safe pow avoiding 0^x NaN on mobile GPUs)
  col = acesToneMap(col);
  col = pow(max(col, vec3(0.0001)), vec3(0.95));

  // Seamless blend into pitch-black cosmic background
  vec3 bg = vec3(0.008, 0.011, 0.022);
  col = max(col, bg);

  gl_FragColor = vec4(col, 1.0);
}
`

const hexToVec3 = (hex: string): [number, number, number] => {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) {
    return [1, 0.48, 0.26]
  }
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

const compileShader = (gl: WebGLRenderingContext, type: number, source: string) => {
  const shader = gl.createShader(type)
  if (!shader) {
    return null
  }
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

/**
 * Gargantua interactive WebGL black hole:
 * - Deep, fluid, raymarched relativistic accretion disk & gravitational lensing
 * - Swiping/gliding creates a weighty spacecraft flyby: camera smoothly orbits & approaches
 *   so Gargantua slowly looms larger, then drifts back with cinematic inertia.
 */
export const BlackHole = ({
  className,
  variant = 'hero',
}: {
  className?: string
  variant?: 'hero' | 'preview'
}) => {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [fallback, setFallback] = useState(false)

  const motionRef = useRef({
    dragging: false,
    lastX: 0,
    lastY: 0,
    yaw: 0,
    targetYaw: 0,
    pitchOffset: 0,
    targetPitchOffset: 0,
    flyby: 0,
    targetFlyby: 0,
  })

  useEffect(() => {
    const host = hostRef.current
    const canvas = canvasRef.current
    if (!host || !canvas) {
      return
    }

    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    })
    if (!gl) {
      setFallback(true)
      return
    }

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
    if (!vert || !frag) {
      setFallback(true)
      return
    }

    const program = gl.createProgram()
    if (!program) {
      setFallback(true)
      return
    }
    gl.attachShader(program, vert)
    gl.attachShader(program, frag)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      setFallback(true)
      return
    }

    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

    const aPos = gl.getAttribLocation(program, 'aPos')
    const uRes = gl.getUniformLocation(program, 'uRes')
    const uTime = gl.getUniformLocation(program, 'uTime')
    const uCamDist = gl.getUniformLocation(program, 'uCamDist')
    const uYaw = gl.getUniformLocation(program, 'uYaw')
    const uPitch = gl.getUniformLocation(program, 'uPitch')
    const uSpin = gl.getUniformLocation(program, 'uSpin')
    const uGlow = gl.getUniformLocation(program, 'uGlow')
    const uCenterY = gl.getUniformLocation(program, 'uCenterY')
    const uPrimary = gl.getUniformLocation(program, 'uPrimary')
    const uHighlight = gl.getUniformLocation(program, 'uHighlight')
    const uAccent = gl.getUniformLocation(program, 'uAccent')

    const syncSize = () => {
      const rect = host.getBoundingClientRect()
      const maxDpr = window.innerWidth < 768 ? 1.35 : 1.4
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr)
      const w = Math.max(1, Math.round(rect.width * dpr))
      const h = Math.max(1, Math.round(rect.height * dpr))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      gl.viewport(0, 0, w, h)
    }

    syncSize()
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null
    resizeObserver?.observe(host)

    let raf = 0
    let lastNow = performance.now()
    let elapsed = 0

    const render = (now: number) => {
      raf = requestAnimationFrame(render)
      if (document.hidden) {
        lastNow = now
        return
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000))
      lastNow = now
      elapsed += dt

      const m = motionRef.current
      if (!m.dragging) {
        // Weighty cinematic relaxation back to calm orbital drift
        m.targetFlyby *= Math.exp(-dt * 0.55)
        m.targetYaw *= Math.exp(-dt * 0.45)
        m.targetPitchOffset *= Math.exp(-dt * 0.65)
      }

      const ease = 1 - Math.exp(-dt * (m.dragging ? 2.6 : 1.35))
      m.flyby += (m.targetFlyby - m.flyby) * ease
      m.yaw += (m.targetYaw - m.yaw) * ease
      m.pitchOffset += (m.targetPitchOffset - m.pitchOffset) * ease

      const appearance = useCosmosAppearance.getState()
      // Interstellar-style near-edge-on inclination (~6.5 deg at default tilt=76)
      const baseTiltRad = ((90 - appearance.tilt) * 0.48 * Math.PI) / 180
      const pitch = Math.max(-0.32, Math.min(0.38, baseTiltRad + m.pitchOffset + Math.sin(elapsed * 0.14) * 0.012))
      const yaw = m.yaw + Math.sin(elapsed * 0.09) * 0.06

      const isPortrait = canvas.height > canvas.width * 1.05
      const baseDist = variant === 'preview' ? 11.4 : isPortrait ? 16.6 : 12.2
      const flybyApproach = variant === 'preview' ? 3.4 : isPortrait ? 6.4 : 4.6
      const camDist = (baseDist - m.flyby * flybyApproach) / Math.max(0.75, appearance.scale)

      const primary = hexToVec3(appearance.primary)
      const highlight = hexToVec3(appearance.highlight)
      const accent = hexToVec3(appearance.accent)

      gl.useProgram(program)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

      gl.uniform2f(uRes, canvas.width, canvas.height)
      gl.uniform1f(uTime, elapsed)
      gl.uniform1f(uCamDist, camDist)
      gl.uniform1f(uYaw, yaw)
      gl.uniform1f(uPitch, pitch)
      gl.uniform1f(uSpin, appearance.spinSpeed)
      gl.uniform1f(uGlow, appearance.glow * (1 + m.flyby * 0.18))
      gl.uniform1f(uCenterY, variant === 'preview' ? 0.0 : isPortrait ? 0.12 : 0.12)
      gl.uniform3f(uPrimary, primary[0], primary[1], primary[2])
      gl.uniform3f(uHighlight, highlight[0], highlight[1], highlight[2])
      gl.uniform3f(uAccent, accent[0], accent[1], accent[2])

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }

    raf = requestAnimationFrame(render)

    return () => {
      cancelAnimationFrame(raf)
      resizeObserver?.disconnect()
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
      gl.deleteShader(vert)
      gl.deleteShader(frag)
    }
  }, [variant])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const m = motionRef.current
    m.dragging = true
    m.lastX = event.clientX
    m.lastY = event.clientY
    m.targetFlyby = Math.max(m.targetFlyby, 0.55)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const m = motionRef.current
    if (!m.dragging) {
      if (event.pointerType === 'mouse') {
        const box = hostRef.current?.getBoundingClientRect()
        if (!box || box.width === 0 || box.height === 0) {
          return
        }
        const nx = ((event.clientX - box.left) / box.width - 0.5) * 2
        const ny = ((event.clientY - box.top) / box.height - 0.5) * 2
        m.targetYaw = nx * 0.28
        m.targetPitchOffset = ny * 0.12
        m.targetFlyby = Math.min(0.45, Math.hypot(nx, ny) * 0.32)
      }
      return
    }
    const dx = event.clientX - m.lastX
    const dy = event.clientY - m.lastY
    m.lastX = event.clientX
    m.lastY = event.clientY
    const travel = Math.hypot(dx, dy)
    m.targetYaw = Math.max(-0.75, Math.min(0.75, m.targetYaw + dx * 0.0042))
    m.targetPitchOffset = Math.max(-0.22, Math.min(0.24, m.targetPitchOffset + dy * 0.0028))
    m.targetFlyby = Math.min(1, m.targetFlyby + travel * 0.006 + 0.012)
  }

  const endInteraction = () => {
    motionRef.current.dragging = false
  }

  return (
    <div
      ref={hostRef}
      className={clsx(styles.hole, className)}
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endInteraction}
      onPointerCancel={endInteraction}
      onPointerLeave={endInteraction}
    >
      {fallback ? (
        <div className={styles.fallback} />
      ) : (
        <canvas ref={canvasRef} className={styles.canvas} />
      )}
    </div>
  )
}
