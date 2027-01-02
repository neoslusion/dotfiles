import type { PetStage } from '../types'

// One character per pixel, facing right. Drawn in the pet's own colors:
//   . clear   o outline   b body   l light   d shade   y belly
//   h horn    g wing      G wing shade       s spot    c crown
export type Sprite = {
  readonly rows: readonly string[]
  // Top left of each 2x2 eye, and the left end of the 2 pixel mouth.
  readonly eyes: readonly [readonly [number, number], readonly [number, number]]
  readonly mouth: readonly [number, number]
  // Rows from here down swap to `step` on every other walking frame.
  readonly step: readonly string[]
}

const EGG: Sprite = {
  rows: [
    '....ooo....',
    '..oolllbo..',
    '.olllbbbbo.',
    '.ollbbbsbo.',
    'ollbbbbbbbo',
    'olbbbbbbbbo',
    'obbbbbbbbdo',
    'obsbbbbbbdo',
    '.obbbbsddo.',
    '..ooooooo..',
  ],
  eyes: [[2, 4], [7, 4]],
  mouth: [5, 6],
  step: ['..ooooooo..'],
}

const BABY: Sprite = {
  rows: [
    '...h.....h..',
    '..ohoooooho.',
    '.ollllbbbbo.',
    'ollllbbbbbbo',
    'ollbbbbbbbbo',
    'olbbbbbbbbbo',
    'obbbbbbbbbdo',
    'obbyyyyyybdo',
    '.obyyyyyydo.',
    '..ooo..ooo..',
  ],
  eyes: [[2, 4], [8, 4]],
  mouth: [5, 6],
  step: ['.ooo....ooo.'],
}

const KID: Sprite = {
  rows: [
    '......h.....h..',
    '......hh...hh..',
    '.....ooooooooo.',
    '....ollllbbbbbo',
    '....olllbbbbbbo',
    '....olbbbbbbbbo',
    'o...obbbbbbbbdo',
    'oo...oobbbbboo.',
    'obo.ggobyyybo..',
    'obboggobyyybo..',
    '.obbbbbbyyydo..',
    '..ooooooo.ooo..',
  ],
  eyes: [[6, 4], [11, 4]],
  mouth: [9, 6],
  step: ['..oooooooooo...'],
}

const ADULT: Sprite = {
  rows: [
    '..g......h.....h..',
    '.ggg.....hh...hh..',
    '.gGgg...ooooooooo.',
    'ggGgGg.ollllbbbbbo',
    'gGgGgG.olllbbbbbbo',
    'g.g.gGgolbbbbbbbbo',
    'o....gGobbbbbbbbdo',
    'oo....ggoobbbbboo.',
    'obo..oobbbyyyybo..',
    'obboobbbbbyyyybo..',
    '.obbbbbbbbyyyydo..',
    '..ooooooooo.oooo..',
  ],
  eyes: [[9, 4], [14, 4]],
  mouth: [12, 6],
  step: ['...oooo.ooooooo...'],
}

const LEGEND: Sprite = {
  rows: [
    '..g........c.c.c..',
    'gggg.....h.ccccc.h',
    'gGggg....hoooooooh',
    'GgGggg..ollllbbbbo',
    'gGgGgGg.olllbbbbbo',
    'g.gGgGggolbbbbbbbo',
    'o.g.gGgGobbbbbbbdo',
    'oo...gGggoobbbboo.',
    'obo..oobsbyyyybo..',
    'obboobbsbbyyyybo..',
    '.obbsbbbbbyyyydo..',
    '..ooooooooo.oooo..',
  ],
  eyes: [[9, 4], [14, 4]],
  mouth: [12, 6],
  step: ['...oooo.ooooooo...'],
}

export const SPRITES: Record<PetStage, Sprite> = {
  egg: EGG, baby: BABY, kid: KID, adult: ADULT, legend: LEGEND,
}

// Fixed colors (Solarized Osaka). A prop is what the pet holds while Claude works.
export type Prop = 'read' | 'edit' | 'run' | 'web' | 'think'
export const PROPS: Record<Prop, readonly string[]> = {
  read: [
    'BB...BB',
    'WWBBBWW',
    'WxWBWxW',
    'WWWBWWW',
    'WxWBWxW',
    'BBBBBBB',
  ],
  edit: [
    '.....RR',
    '....OOR',
    '...OOO.',
    '..OOO..',
    '.WOO...',
    '.xW....',
  ],
  run: [
    'SSSSSSSS',
    'SkkkkkkS',
    'SkGkkkkS',
    'SkkGkkkS',
    'SkGkGGkS',
    'SSSSSSSS',
  ],
  web: [
    '.CCC..',
    'CWkkC.',
    'CkkkC.',
    'CkkkC.',
    '.CCCS.',
    '.....S',
  ],
  think: [],
}

export const APPLE = ['...G.', '.RGR.', 'RWRRR', 'RRRRR', '.RRR.'] as const
export const HEART = ['P.P', 'PPP', '.P.'] as const
export const CLOUD = ['..aaa....', '.aaaaaa..', 'aaaaaaaaa', '.AAAAAAA.'] as const
export const SUN = ['.YYY.', 'YYYYY', 'YYYYY', 'YYYYY', '.YYY.'] as const
export const MOON = ['.MM.', 'MM..', 'MM..', '.MMM'] as const
