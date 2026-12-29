import { Component, type RefObject } from 'react'

/** What moves aside with a song. The buttons and a visible player stay. */
const PARTS = ['jam-deck', 'jam-words', 'jam-song', 'jam-add']
/** Old and new move as one strip, like changing the channel, so they never overlap. */
const SLIDE: KeyframeAnimationOptions = { duration: 760, easing: 'cubic-bezier(0.65, 0, 0.2, 1)', fill: 'both' }

interface Props {
  /** The song that is on: another one starts the change. */
  id: string | null
  stage: RefObject<HTMLElement | null>
}

interface Old {
  node: HTMLElement
  left: number
  top: number
  width: number
  height: number
}

/**
 * Another song: the old one leaves to the left, the next comes from the right,
 * with a moment of TV snow in between. A class, because only
 * `getSnapshotBeforeUpdate` still sees the old song on the page.
 */
export class SongSwap extends Component<Props> {
  private stop: (() => void) | null = null

  getSnapshotBeforeUpdate(prev: Props): Old[] | null {
    const stage = this.props.stage.current
    if (!stage || !prev.id || !this.props.id || prev.id === this.props.id || document.hidden || lessMotion()) return null
    const box = stage.getBoundingClientRect()
    return parts(stage).map((part) => {
      const at = part.getBoundingClientRect()
      const node = part.cloneNode(true) as HTMLElement
      // The copy of the record is as far round as the record itself.
      const spin = part.querySelector('.jam-spin')
      const copy = node.querySelector<HTMLElement>('.jam-spin')
      if (spin && copy) {
        copy.style.transform = getComputedStyle(spin).transform
        copy.style.animation = 'none'
      }
      return {
        node,
        left: at.left - box.left - stage.clientLeft + stage.scrollLeft,
        top: at.top - box.top - stage.clientTop + stage.scrollTop,
        width: at.width,
        height: at.height,
      }
    })
  }

  componentDidUpdate(prev: Props, _state: unknown, old: Old[] | null) {
    if (prev.id !== this.props.id) this.stop?.()
    const stage = this.props.stage.current
    if (old && stage) this.stop = swap(stage, old)
  }

  componentWillUnmount() {
    this.stop?.()
  }

  render() {
    return null
  }
}

const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function parts(stage: HTMLElement): HTMLElement[] {
  return PARTS.flatMap((name) => stage.querySelector<HTMLElement>(`:scope > .${name}`) ?? [])
}

function swap(stage: HTMLElement, old: Old[]): () => void {
  const far = stage.clientWidth
  const layer = document.createElement('div')
  layer.className = 'jam-leaving'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  layer.style.top = `${stage.scrollTop}px`
  const running: Animation[] = []

  old.forEach(({ node, left, top, width, height }) => {
    Object.assign(node.style, { position: 'absolute', margin: '0', left: `${left}px`, top: `${top - stage.scrollTop}px`, width: `${width}px`, height: `${height}px` })
    layer.append(node)
    running.push(
      node.animate([{ transform: 'none' }, { transform: `translateX(${-far}px)` }], SLIDE),
    )
  })
  const snow = document.createElement('div')
  snow.className = 'jam-snow'
  snow.style.backgroundImage = snowTile()
  layer.append(snow)
  stage.append(layer)
  stage.classList.add('is-swapping')

  running.push(
    layer.animate([{ '--snow': 0 }, { '--snow': 1, offset: 0.3 }, { '--snow': 1, offset: 0.55 }, { '--snow': 0 }] as Keyframe[], { duration: SLIDE.duration, fill: 'both' }),
    ...parts(stage).map((part) => part.animate([{ transform: `translateX(${far}px)` }, { transform: 'none' }], SLIDE)),
  )

  let over = false
  const stop = () => {
    if (over) return
    over = true
    for (const animation of running) animation.cancel()
    layer.remove()
    stage.classList.remove('is-swapping')
  }
  Promise.all(running.map((animation) => animation.finished)).then(stop, () => {})
  return stop
}

let tile: string | null = null

/** One small square of snow, drawn once; the styles make it jump about. */
function snowTile(): string {
  if (tile !== null) return tile
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return (tile = 'none')
  const image = ctx.createImageData(size, size)
  let seed = 7
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  for (let i = 0; i < image.data.length; i += 4) {
    image.data.fill(random() * 255, i, i + 3)
    image.data[i + 3] = 60 + random() * 195
  }
  ctx.putImageData(image, 0, 0)
  return (tile = `url(${canvas.toDataURL()})`)
}
