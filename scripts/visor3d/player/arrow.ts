import * as THREE from 'three'
import type { Move } from './measure'

const STEPS = 22
const ROUND = 5

export interface ArrowStyle {
  color: THREE.ColorRepresentation
  /** The thin line around it. */
  edge: THREE.ColorRepresentation
  /** How strongly it covers the body, from 0 to 1. */
  opacity: number
}
export const ARROW: ArrowStyle = { color: 0xffe500, edge: 0x201a00, opacity: 0.82 }

/**
 * A curved arrow from the wrong place to the right one. It is flat, always faces the camera, and
 * is drawn over everything else but lets the body show through.
 */
export class Arrow {
  readonly group = new THREE.Group()
  readonly tail = new THREE.Vector3()
  private readonly axis = new THREE.Vector3(0, 1, 0)
  private readonly bulge: THREE.Vector3
  private readonly long: number
  private readonly bow: number
  private readonly head: number
  private clear = 0

  /** `height` is how much of the room the picture shows, in metres. */
  constructor(
    private readonly move: Move,
    readonly height: number,
    private style: ArrowStyle = ARROW,
  ) {
    this.long = Math.min(0.4 * height, Math.max(0.22 * height, move.size))
    this.bulge = new THREE.Vector3().fromArray(move.bend)
    this.bow = Math.min(0.3, Math.max(0.13, this.bulge.length() / move.size))
    this.head = 0.07 * height
    this.group.add(this.layer(0.0045 * height, 20), this.layer(0, 21))
    this.dress(style)
  }

  /** Changes how it looks. */
  dress(style: ArrowStyle) {
    this.style = style
    const [edge, face] = (this.group.children as THREE.Mesh[]).map((mesh) => mesh.material as THREE.MeshBasicMaterial)
    edge.color.set(style.edge)
    face.color.set(style.color)
  }

  /** `at` is the moment of the movement and `grown` how much of the arrow is out, both from 0 to 1. */
  follow(at: number, grown: number) {
    const { to, way, size } = this.move
    const x = at * to.length
    const n = Math.floor(x) % to.length
    const next = (n + 1) % to.length
    const mix = (list: number[][]) => new THREE.Vector3().fromArray(list[n]).lerp(new THREE.Vector3().fromArray(list[next]), x - Math.floor(x))
    const along = mix(way)
    const share = along.length() / size
    // It fades where wrong and right are the same.
    this.clear = THREE.MathUtils.clamp((share - 0.1) / 0.25, 0, 1)
    this.group.visible = this.clear > 0.02
    if (!this.group.visible) return
    this.axis.copy(along).normalize()
    this.tail.copy(mix(to)).addScaledVector(this.axis, -this.long)
    for (const mesh of this.group.children as THREE.Mesh[]) this.shape(mesh, this.head + grown * (this.long - this.head))
  }

  dispose() {
    for (const mesh of this.group.children as THREE.Mesh[]) {
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
  }

  private layer(edge: number, order: number) {
    const hub = 2 * (STEPS + 1)
    const around = 3 * (ROUND + 1)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * (hub + 1 + around)), 3))
    // The tail starts thin and see-through.
    const colors = new Float32Array(4 * (hub + 1 + around)).fill(1)
    for (let i = 0; i <= STEPS; i++) colors[8 * i + 3] = colors[8 * i + 7] = Math.min(1, (1.6 * i) / STEPS)
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4))
    const faces: number[] = []
    for (let i = 0; i < 2 * STEPS; i += 2) faces.push(i, i + 1, i + 2, i + 1, i + 3, i + 2)
    for (let i = 0; i < around; i++) faces.push(hub, hub + 1 + i, hub + 1 + ((i + 1) % around))
    geometry.setIndex(faces)
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.userData.edge = edge
    mesh.renderOrder = order
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      const look = camera.position.clone().sub(this.tail).normalize()
      // Seen from its end it would be a stub, so it fades out there too.
      const side = Math.sqrt(Math.max(0, 1 - look.dot(this.axis) ** 2))
      // The line around it is about half as strong.
      const strength = this.style.opacity * (edge ? 0.55 : 1)
      material.opacity = this.clear * strength * THREE.MathUtils.clamp((side - 0.3) / 0.25, 0, 1)
      const z = look.projectOnPlane(this.axis).normalize()
      const y = z.clone().cross(this.axis)
      if (y.dot(this.bulge) < 0) {
        y.negate()
        z.negate()
      }
      mesh.matrixWorld.makeBasis(this.axis, y, z).setPosition(this.tail)
    }
    return mesh
  }

  /** x goes from wrong to right and y to the side of the bend. */
  private shape(mesh: THREE.Mesh, tip: number) {
    const { bow, long, head, height } = this
    const edge = mesh.userData.edge as number
    const at = mesh.geometry.getAttribute('position')
    const y = (x: number) => 4 * bow * x * (1 - x / long)
    const lean = (x: number) => Math.atan(4 * bow * (1 - (2 * x) / long))
    const end = Math.max(0.001, tip - 0.8 * head)
    for (let i = 0; i <= STEPS; i++) {
      const x = (i / STEPS) * end
      const wide = 0.0135 * height * (0.25 + 0.75 * Math.min(1, (1.5 * i) / STEPS)) + edge
      const [dx, dy] = [-Math.sin(lean(x)) * wide, Math.cos(lean(x)) * wide]
      at.setXYZ(2 * i, x + dx, y(x) + dy, 0)
      at.setXYZ(2 * i + 1, x - dx, y(x) - dy, 0)
    }
    // The head is a triangle along the curve, with round corners.
    const turn = lean(tip - head / 2)
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
    const put = (i: number, u: number, v: number) => at.setXYZ(i, tip + u * cos - v * sin, y(tip) + u * sin + v * cos, 0)
    const half = 0.042 * height + 1.5 * edge
    const points = [[1.8 * edge, 0], [-head - edge, half], [-head - edge, -half]]
    let n = 2 * (STEPS + 1)
    put(n++, -0.62 * head, 0)
    points.forEach((p, i) => {
      const part = i ? 0.22 : 0.16
      const [from, to] = [points[(i + 2) % 3], points[(i + 1) % 3]].map((o) => p.map((v, c) => v + part * (o[c] - v)))
      for (let k = 0; k <= ROUND; k++) {
        const t = k / ROUND
        const [u, v] = p.map((corner, c) => (1 - t) ** 2 * from[c] + 2 * t * (1 - t) * corner + t * t * to[c])
        put(n++, u, v)
      }
    })
    at.needsUpdate = true
  }
}

/** Seen from the side, left and right fall on top of each other: one is enough. `look` goes from the body to the camera. */
export function single(arrows: Arrow[], look: THREE.Vector3) {
  const [a, b] = arrows.filter((arrow) => arrow.group.visible)
  if (!a || !b || a.tail.clone().sub(b.tail).projectOnPlane(look).length() > 0.09 * a.height) return
  const behind = a.tail.dot(look) < b.tail.dot(look) ? a : b
  behind.group.visible = false
}
