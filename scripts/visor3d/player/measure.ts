import type { Skin } from './skin'

/** Where a mistake is worst, and what has to move there. */
export interface Move {
  /** The right place at every sample of the movement. */
  to: Vec[]
  /** From the wrong place to the right one at every sample. Zero where no arrow should show. */
  way: Vec[]
  /** Length of the way at the worst moment, in metres. */
  size: number
  /** To the side the part swings round its joint, halfway between wrong and right. */
  bend: Vec
}

type Vec = number[]
interface Spot {
  id: string
  region: string
  label?: string
}

const SAMPLES = 30
/** In metres. Less than this is not worth an arrow. */
const SMALL = 0.02

// An arrow sits on the part the mistake is about, or there is none. These are the parts it may
// move to when the marked spot itself stays in place: shares of body height, arms hanging down.
const arm = (x: number, y: number) => x > 0.11 && y > 0.4
const leg = (x: number, y: number) => x < 0.13 && y < 0.5
const trunk = (x: number, y: number) => x < 0.12 && y > 0.5 && y < 0.82
const PARTS: Record<string, (x: number, y: number) => boolean> = {
  neck: (_, y) => y > 0.84,
  back: trunk,
  torso: trunk,
  chest: (x, y) => trunk(x, y) || arm(x, y),
  shoulders: arm,
  elbows: arm,
  wrists: arm,
  arms: arm,
  hips: (x, y) => leg(x, y) || trunk(x, y),
  knees: leg,
  feet: leg,
}
/** Mistakes of the trunk that are put right by lifting or lowering the chest. */
const CHEST = ['back', 'slouch', 'lean', 'swing', 'over', 'soft', 'hunch', 'side', 'straight', 'off']

const minus = (a: Vec, b: Vec) => a.map((v, i) => v - b[i])
const dot = (a: Vec, b: Vec) => a.reduce((sum, v, i) => sum + v * b[i], 0)
const long = (a: Vec) => Math.hypot(...a)
const middle = (a: Vec, b: Vec) => a.map((v, i) => (v + b[i]) / 2)

function centre(points: Float32Array, ids: ArrayLike<number>): Vec {
  const out = [0, 0, 0]
  for (let i = 0; i < ids.length; i++) for (let c = 0; c < 3; c++) out[c] += points[3 * ids[i] + c] / ids.length
  return out
}

const apart = (a: Float32Array, i: number, b: Float32Array, j: number) =>
  Math.hypot(a[3 * i] - b[3 * j], a[3 * i + 1] - b[3 * j + 1], a[3 * i + 2] - b[3 * j + 2])

/** Averaged with its neighbours, so an arrow turns smoothly. The movement is a loop: the ends meet. */
function steady(ways: Vec[]) {
  const n = ways.length
  const smooth = ways.map((_, i) => {
    const out = [0, 0, 0]
    for (let d = -3; d <= 3; d++) ways[(i + d + n) % n].forEach((v, c) => (out[c] += ((4 - Math.abs(d)) / 16) * v))
    return out
  })
  const turn = (a: Vec, b: Vec) => {
    const size = long(a) * long(b)
    return size ? Math.acos(Math.min(1, Math.max(-1, dot(a, b) / size))) : 0
  }
  // Where it would still whip round, the arrow is left out for that moment.
  return smooth.map((way, i) => (Math.max(turn(way, smooth[(i + 1) % n]), turn(way, smooth[(i + n - 1) % n])) > 0.6 ? [0, 0, 0] : way))
}

/**
 * Compares the wrong form with the right one over the whole movement. `skin` is posed many times,
 * so it must not be the one on the screen. Returns nothing when an arrow would not help.
 */
export async function measure(skin: Skin, { id, region, label = '' }: Spot): Promise<Move[]> {
  const { clip, rest } = skin
  const count = rest.length / 3
  const poses: { frame: number; wrong: Float32Array; right: Float32Array }[] = []
  for (let n = 0; n < SAMPLES; n++) {
    const frame = Math.floor((n * skin.frames) / SAMPLES)
    skin.pose(frame, { [id]: 1 }, false)
    const wrong = skin.points.slice()
    skin.pose(frame, { good: 1 }, false)
    poses.push({ frame, wrong, right: skin.points.slice() })
    // Leave time for the picture in between.
    if (n % 5 === 4) await new Promise((next) => setTimeout(next))
  }

  let height = 0
  for (let i = 1; i < rest.length; i += 3) height = Math.max(height, rest[i])
  const place = (test: (x: number, y: number, z: number) => boolean) =>
    Array.from({ length: count }, (_, i) => i).filter((i) => test(Math.abs(rest[3 * i]) / height, rest[3 * i + 1] / height, rest[3 * i + 2] / height))
  const travel = (ids: ArrayLike<number>) => poses.map(({ wrong, right }) => minus(centre(right, ids), centre(wrong, ids)))

  let groups: ArrayLike<number>[] = ['L', 'R'].filter((s) => clip.has(region + s)).map((s) => clip.array(region + s, Uint16Array))
  // A bent neck is put right with the head, and a round back with the chest.
  const named =
    region === 'neck' ? place((_, y) => y > 0.88)
    : ['back', 'torso', 'chest'].includes(region) && CHEST.includes(id) ? place((x, y, z) => x < 0.06 && y > 0.7 && y < 0.8 && z > 0)
    : []
  const sure = named.length > 0 && Math.max(...travel(named).map(long)) > SMALL
  if (sure) groups = [named]

  // An arched back moves together with the trunk around it, which can hide which way it bends.
  // It is measured against the chest and the hips.
  const chest = id === 'arch' ? travel(place((x, y) => x < 0.1 && y > 0.72 && y < 0.78)) : []
  const pelvis = id === 'arch' ? travel(place((x, y) => x < 0.1 && y > 0.48 && y < 0.53)) : []
  const drift = poses.map((_, n) => (id === 'arch' ? middle(chest[n], pelvis[n]) : [0, 0, 0]))

  // "Not deep enough" never comes with an arrow that goes up, not even on the way back.
  const lower = /too shallow|deep enough|too high/i.test(label)
  const agrees = (way: Vec) => !lower || way[1] < 0

  let worst = 0
  let marked = 0
  for (const ids of groups) {
    travel(ids).forEach((v, n) => {
      const way = minus(v, drift[n])
      if (agrees(way) && long(way) > marked) [marked, worst] = [long(way), n]
    })
  }
  let most = { size: 0, n: 0, at: 0 }
  const part = PARTS[region] ?? (() => true)
  const near = place(part).filter((_, i) => i % 5 === 0)
  poses.forEach(({ wrong, right }, n) => {
    for (const at of near) {
      const size = apart(right, at, wrong, at)
      if (size > most.size && (!lower || right[3 * at + 1] < wrong[3 * at + 1])) most = { size, n, at }
    }
  })
  if (most.size < SMALL || (lower && region === 'hips' && marked < 0.015)) return []

  // Hips and shrugged shoulders move little, but they are the whole point.
  const enough = sure || (lower && region === 'hips') ? 0 : id === 'arch' ? 0.015 : region === 'hips' || id === 'shrug' ? 0.012 : Math.max(0.025, 0.3 * most.size)
  if (marked < enough) {
    // The marked spot hardly moves, so follow what does, and the same place on the other side.
    worst = most.n
    const { wrong, right } = poses[worst]
    const around = (i: number) => Array.from({ length: count }, (_, j) => j).filter((j) => apart(right, i, right, j) < 0.07)
    groups = [around(most.at)]
    const [x, y, z] = rest.subarray(3 * most.at, 3 * most.at + 3)
    let twin = -1
    let gap = 0.03
    for (let j = 0; j < count; j++) {
      const d = Math.hypot(rest[3 * j] + x, rest[3 * j + 1] - y, rest[3 * j + 2] - z)
      if (d < gap) [gap, twin] = [d, j]
    }
    if (twin >= 0 && apart(right, most.at, right, twin) > 0.15 && apart(right, twin, wrong, twin) > 0.6 * most.size) groups.push(around(twin))
  }

  skin.pose(poses[worst].frame, { [id]: 0.5, good: 0.5 }, false)
  const halfway = skin.points.slice()
  skin.pose(poses[worst].frame, { good: 1 })
  let moves = groups.map((ids) => {
    const ways = travel(ids).map((v, n) => minus(v, drift[n]))
    const to = poses.map(({ right }) => centre(right, ids))
    let bend = minus(centre(halfway, ids), minus(to[worst], ways[worst].map((v) => v / 2)))
    // Next to nothing: bow away from the body, and up.
    if (long(bend) < 0.03 * long(ways[worst])) bend = [0.004 * Math.sign(to[worst][0]), 0.006, 0.002]
    return { to, ways, bend, out: centre(skin.normals, ids) }
  })
  const size = (m: { ways: Vec[] }) => long(m.ways[worst])
  // An arched back is put right towards the back, never further into the arch.
  if (id === 'arch') moves = moves.filter((m) => dot(m.ways[worst], m.out) > 0)
  const largest = Math.max(0, ...moves.map(size))
  moves = moves.filter((m) => size(m) > 0.5 * largest)
  if (moves.length === 2) {
    const [a, b] = moves
    if (id === 'knees' && Math.abs(a.to[worst][2] - b.to[worst][2]) > 0.2) {
      // In a lunge it is the front knee. The body looks along z.
      moves = [a.to[worst][2] > b.to[worst][2] ? a : b]
    } else if (long(minus(a.to[worst], b.to[worst])) < 0.15) {
      // Left and right of the spine: one arrow is clearer than two on top of each other.
      moves = [{ to: a.to.map((v, n) => middle(v, b.to[n])), ways: a.ways.map((v, n) => middle(v, b.ways[n])), bend: middle(a.bend, b.bend), out: a.out }]
    }
  }
  return moves.map((m) => ({ to: m.to, way: steady(m.ways).map((way) => (agrees(way) ? way : [0, 0, 0])), size: size(m), bend: m.bend }))
}
