import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { Theme } from '../../lib/theme'

// 粒子密度按画面面积定，小屏不至于挤成一团。
const MAX_PARTICLES = 2600
const MIN_PARTICLES = 600
const AREA_PER_PARTICLE = 500
const FIELD_SCALE = 1 / 200
const FLOW_SPEED = 42
const DRIFT_X = 16
const DRIFT_Y = 3.5
// 60fps 下每帧保留的亮度；实际按 dt 折算，掉帧时拖尾长度不变。
const TRAIL_FADE = 0.975
const POINTER_RADIUS = 190
const POINTER_STRENGTH = 34

interface Wave {
  fx: number
  fy: number
  amp: number
  speed: number
  phase: number
}

// 速度场取标量势 ψ 的旋度（∂ψ/∂y, -∂ψ/∂x），因此天然无散，粒子不会堆成一团。
const WAVES: Wave[] = [
  { fx: 1.0, fy: 0.32, amp: 1.0, speed: 0.11, phase: 0 },
  { fx: -0.42, fy: 1.12, amp: 0.8, speed: -0.07, phase: 1.7 },
  { fx: 1.71, fy: -1.23, amp: 0.45, speed: 0.16, phase: 4.1 },
  { fx: -2.34, fy: 1.92, amp: 0.24, speed: -0.21, phase: 2.6 },
]

const PALETTE = {
  dark: { bg: '#13181b', a: '#7fd9e6', b: '#e2b66a', additive: true, opacity: 0.36 },
  light: { bg: '#f3f3ed', a: '#1c6f7a', b: '#a8692a', additive: false, opacity: 0.44 },
} as const

function hexToVec3(hex: string): THREE.Vector3 {
  const value = Number.parseInt(hex.slice(1), 16)
  return new THREE.Vector3(
    ((value >> 16) & 255) / 255,
    ((value >> 8) & 255) / 255,
    (value & 255) / 255,
  )
}

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

interface FlowFieldProps {
  theme: Theme
}

export function FlowField({ theme }: FlowFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        alpha: false,
        powerPreference: 'high-performance',
      })
    } catch {
      // WebGL 不可用时保留 CSS 渐变兜底，不影响入口本身。
      return
    }

    const palette = PALETTE[theme]
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const camera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1)
    renderer.setPixelRatio(dpr)
    renderer.autoClear = false

    const makeTarget = () =>
      new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, stencilBuffer: false })
    let readTarget = makeTarget()
    let writeTarget = makeTarget()

    const quadGeometry = new THREE.PlaneGeometry(2, 2)
    const fadeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uFade: { value: TRAIL_FADE },
        uBg: { value: hexToVec3(palette.bg) },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uFade;
        uniform vec3 uBg;
        varying vec2 vUv;
        void main() {
          gl_FragColor = vec4(mix(uBg, texture2D(tDiffuse, vUv).rgb, uFade), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    })
    const displayMaterial = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    })
    const fadeScene = new THREE.Scene()
    fadeScene.add(new THREE.Mesh(quadGeometry, fadeMaterial))
    const displayScene = new THREE.Scene()
    displayScene.add(new THREE.Mesh(quadGeometry, displayMaterial))

    const particleCount = Math.min(
      MAX_PARTICLES,
      Math.max(
        MIN_PARTICLES,
        Math.round((canvas.clientWidth * canvas.clientHeight) / AREA_PER_PARTICLE),
      ),
    )
    const positions = new Float32Array(particleCount * 3)
    const tints = new Float32Array(particleCount)
    const scales = new Float32Array(particleCount)
    const speeds = new Float32Array(particleCount)
    for (let index = 0; index < particleCount; index += 1) {
      tints[index] = Math.random() < 0.22 ? 1 : 0
      scales[index] = 0.6 + Math.random() * 0.9
      speeds[index] = 0.55 + Math.random() * 0.9
    }

    const geometry = new THREE.BufferGeometry()
    const positionAttribute = new THREE.BufferAttribute(positions, 3)
    positionAttribute.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('position', positionAttribute)
    geometry.setAttribute('aTint', new THREE.BufferAttribute(tints, 1))
    geometry.setAttribute('aScale', new THREE.BufferAttribute(scales, 1))

    const pointsMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColorA: { value: hexToVec3(palette.a) },
        uColorB: { value: hexToVec3(palette.b) },
        uSize: { value: 1.7 * dpr },
        uOpacity: { value: palette.opacity },
      },
      vertexShader: /* glsl */ `
        attribute float aTint;
        attribute float aScale;
        uniform float uSize;
        varying float vTint;
        void main() {
          vTint = aTint;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uSize * aScale;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        uniform float uOpacity;
        varying float vTint;
        void main() {
          vec2 offset = gl_PointCoord - 0.5;
          float falloff = smoothstep(0.25, 0.0, dot(offset, offset));
          gl_FragColor = vec4(mix(uColorA, uColorB, vTint), falloff * uOpacity);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: palette.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    })
    const pointsScene = new THREE.Scene()
    const points = new THREE.Points(geometry, pointsMaterial)
    points.frustumCulled = false
    pointsScene.add(points)

    let width = 1
    let height = 1
    const pointer = { x: 0, y: 0, active: false }

    const scatter = () => {
      for (let index = 0; index < particleCount; index += 1) {
        positions[index * 3] = Math.random() * width
        positions[index * 3 + 1] = Math.random() * height
      }
      positionAttribute.needsUpdate = true
    }

    const resize = () => {
      width = Math.max(1, canvas.clientWidth)
      height = Math.max(1, canvas.clientHeight)
      renderer.setSize(width, height, false)
      readTarget.setSize(Math.round(width * dpr), Math.round(height * dpr))
      writeTarget.setSize(Math.round(width * dpr), Math.round(height * dpr))
      camera.right = width
      camera.top = height
      camera.updateProjectionMatrix()
      const background = hexToVec3(palette.bg)
      // 着色器直接写显示空间的值，清屏色也按原值给，避免色彩管理二次转换。
      renderer.setClearColor(new THREE.Color().setRGB(background.x, background.y, background.z), 1)
      for (const target of [readTarget, writeTarget]) {
        renderer.setRenderTarget(target)
        renderer.clear()
      }
      renderer.setRenderTarget(null)
      scatter()
    }

    const advance = (dt: number, time: number) => {
      const margin = 24
      for (let index = 0; index < particleCount; index += 1) {
        const offset = index * 3
        let x = positions[offset]
        let y = positions[offset + 1]
        let vx = 0
        let vy = 0
        for (const wave of WAVES) {
          const derivative =
            Math.cos((wave.fx * x + wave.fy * y) * FIELD_SCALE + wave.phase + wave.speed * time) *
            wave.amp
          vx += derivative * wave.fy
          vy -= derivative * wave.fx
        }
        if (pointer.active) {
          const dx = x - pointer.x
          const dy = y - pointer.y
          const weight = Math.exp(-(dx * dx + dy * dy) / (POINTER_RADIUS * POINTER_RADIUS))
          vx += (-dy / POINTER_RADIUS) * weight * POINTER_STRENGTH
          vy += (dx / POINTER_RADIUS) * weight * POINTER_STRENGTH
        }
        const speed = speeds[index]
        x += (vx * FLOW_SPEED + DRIFT_X) * speed * dt
        y += (vy * FLOW_SPEED + DRIFT_Y) * speed * dt
        if (x > width + margin) x -= width + margin * 2
        else if (x < -margin) x += width + margin * 2
        if (y > height + margin) y -= height + margin * 2
        else if (y < -margin) y += height + margin * 2
        positions[offset] = x
        positions[offset + 1] = y
      }
      positionAttribute.needsUpdate = true
    }

    const draw = (dt: number) => {
      fadeMaterial.uniforms.uFade.value = Math.pow(TRAIL_FADE, dt * 60)
      fadeMaterial.uniforms.tDiffuse.value = readTarget.texture
      renderer.setRenderTarget(writeTarget)
      renderer.render(fadeScene, camera)
      renderer.render(pointsScene, camera)
      displayMaterial.uniforms.tDiffuse.value = writeTarget.texture
      renderer.setRenderTarget(null)
      renderer.render(displayScene, camera)
      const swap = readTarget
      readTarget = writeTarget
      writeTarget = swap
    }

    const handlePointerMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      pointer.x = event.clientX - rect.left
      pointer.y = height - (event.clientY - rect.top)
      pointer.active = true
    }
    const handlePointerOut = (event: PointerEvent) => {
      if (!event.relatedTarget) pointer.active = false
    }

    resize()
    window.addEventListener('resize', resize)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerout', handlePointerOut)

    let frame = 0
    let last = performance.now()
    let elapsed = 0
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05)
      last = now
      // 掉帧时把一帧拆成几步画，拖尾才连续，不会断成虚线。
      const steps = Math.min(4, Math.max(1, Math.ceil(dt * 90)))
      const step = dt / steps
      for (let index = 0; index < steps; index += 1) {
        elapsed += step
        advance(step, elapsed)
        draw(step)
      }
      frame = window.requestAnimationFrame(tick)
    }

    if (reducedMotion) {
      // 只画一张静止的流场，不做持续动画。
      for (let step = 0; step < 120; step += 1) {
        elapsed += 1 / 60
        advance(1 / 60, elapsed)
        draw(1 / 60)
      }
    } else {
      frame = window.requestAnimationFrame(tick)
    }

    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerout', handlePointerOut)
      geometry.dispose()
      quadGeometry.dispose()
      fadeMaterial.dispose()
      displayMaterial.dispose()
      pointsMaterial.dispose()
      readTarget.dispose()
      writeTarget.dispose()
      renderer.dispose()
    }
  }, [theme])

  return <canvas className="entry-flow" ref={canvasRef} aria-hidden="true" />
}
