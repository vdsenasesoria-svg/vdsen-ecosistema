// T1498: the small wrapper around the 3D player used by both apps. Built into assets/visor3d/visor.js by build.cjs.
import { ExercisePlayer } from './player/index'
import type { Sex } from './player/asset'

export interface Options {
  id: string
  sex: Sex
  data: string
  /** Strength of each working muscle, from the library's catalog. */
  muscles: number[]
}

export async function montar(box: HTMLElement, { id, sex, data, muscles }: Options) {
  box.textContent = ''
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'display:block;width:100%;height:min(340px,52vh);touch-action:none;background:#E9E7E1;border-radius:8px'
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Modelo 3D del ejercicio')
  const status = document.createElement('div')
  status.textContent = 'Cargando modelo 3D…'
  status.style.cssText = 'font-size:12px;opacity:.7;padding:6px 0'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Pausar'
  button.style.cssText = 'min-height:44px;padding:8px 16px;border:1px solid currentColor;border-radius:6px;background:transparent;color:inherit;font:700 12px/1 inherit;cursor:pointer;display:none'
  const row = document.createElement('div')
  row.style.cssText = 'display:flex;gap:10px;align-items:center;justify-content:space-between;margin-top:8px'
  const hint = document.createElement('span')
  hint.textContent = 'Arrastra para girar'
  hint.style.cssText = 'font-size:12px;opacity:.7'
  row.append(hint, button)
  box.append(canvas, status, row)

  const player = new ExercisePlayer(canvas, { data, accent: 0xe0402f, arrows: false })
  try {
    await player.load(id, sex, muscles)
  } catch (error) {
    player.dispose()
    throw error
  }
  status.remove()
  button.style.display = 'inline-block'
  button.onclick = () => {
    if (player.playing) player.pause()
    else player.play()
    button.textContent = player.playing ? 'Pausar' : 'Reproducir'
  }
  return {
    dispose() {
      player.dispose()
      box.textContent = ''
    },
  }
}
