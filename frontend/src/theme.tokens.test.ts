import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMPARISON_PALETTE } from './lib/trading/comparisonColors'

/**
 * The palette for Live light (:root), Live dark (.dark) and Analyzer (.analyzer),
 * written out in sRGB.
 * The stylesheet holds the same colours as oklch(), the form canvas charts and
 * the agent dashboard read at runtime; this converts each back to sRGB and
 * compares, so a typo in a lightness or a hue fails here rather than on screen.
 */
const EXPECTED: Record<string, Record<string, string>> = {
  ':root': {
    '--background': '#FFFFFF',
    '--foreground': '#0F172A',
    '--card': '#FFFFFF',
    '--card-foreground': '#0F172A',
    '--popover': '#FFFFFF',
    '--popover-foreground': '#0F172A',
    '--primary': '#0F172A',
    '--primary-foreground': '#F8FAFC',
    '--secondary': '#F1F4F9',
    '--secondary-foreground': '#0F172A',
    '--muted': '#F1F4F9',
    '--muted-foreground': '#475569',
    '--accent': '#F1F4F9',
    '--accent-foreground': '#0F172A',
    '--destructive': '#CD1622',
    '--destructive-foreground': '#FFFFFF',
    '--border': '#E2E8F0',
    '--input': '#8391A7',
    '--ring': '#C003A0',
    '--chart-1': '#F5A623',
    '--chart-2': '#A3E635',
    '--chart-3': '#22D3EE',
    '--chart-4': '#A78BFA',
    '--chart-5': '#F472B6',
    '--series-1': '#F5A623',
    '--series-2': '#A3E635',
    '--series-3': '#22D3EE',
    '--series-4': '#A78BFA',
    '--series-5': '#F472B6',
    '--sidebar': '#F5F7FB',
    '--sidebar-foreground': '#0F172A',
    '--sidebar-primary': '#C003A0',
    '--sidebar-primary-foreground': '#FFFFFF',
    '--sidebar-accent': '#E8EDF5',
    '--sidebar-accent-foreground': '#0F172A',
    '--sidebar-border': '#E2E8F0',
    '--sidebar-ring': '#C003A0',
    '--profit': '#007A34',
    '--profit-foreground': '#FFFFFF',
    '--loss': '#CD1622',
    '--loss-foreground': '#FFFFFF',
    '--buy': '#1957D2',
    '--buy-foreground': '#FFFFFF',
    '--sell': '#C14900',
    '--sell-foreground': '#FFFFFF',
    '--canvas': '#F5F7FB',
    '--surface': '#FFFFFF',
    '--raised': '#F1F4F9',
    '--pressed': '#E8EDF5',
    '--overlay': '#FFFFFF',
    '--line': '#E2E8F0',
    '--line-strong': '#CBD5E1',
    '--edge': '#8391A7',
    '--grid': '#EEF2F7',
    '--text-2': '#475569',
    '--text-3': '#64748B',
    '--ink': '#0F172A',
    '--on-ink': '#F8FAFC',
    '--brand': '#C003A0',
    '--on-brand': '#FFFFFF',
    '--brand-soft': '#FFE6F7',
    '--warning': '#976200',
    '--info': '#006C9D',
    '--on-fill': '#FFFFFF',
    '--profit-soft': '#DCF7E2',
    '--loss-soft': '#FFE7E5',
    '--buy-soft': '#E4EFFF',
    '--sell-soft': '#FFE9D5',
    '--warning-soft': '#FBEEC9',
    '--series-amber': '#F5A623',
    '--series-lime': '#A3E635',
    '--series-cyan': '#22D3EE',
    '--series-violet': '#A78BFA',
    '--series-pink': '#F472B6',
  },
  '.dark': {
    '--background': '#0F1624',
    '--foreground': '#E6EBF3',
    '--card': '#0F1624',
    '--card-foreground': '#E6EBF3',
    '--popover': '#1A2436',
    '--popover-foreground': '#E6EBF3',
    '--primary': '#E6EBF3',
    '--primary-foreground': '#0F1624',
    '--secondary': '#162033',
    '--secondary-foreground': '#E6EBF3',
    '--muted': '#162033',
    '--muted-foreground': '#A6B2C4',
    '--accent': '#162033',
    '--accent-foreground': '#E6EBF3',
    '--destructive': '#FF5E5E',
    '--destructive-foreground': '#0F1624',
    '--border': '#243049',
    '--input': '#5C6B86',
    '--ring': '#F94AD3',
    '--chart-1': '#F5A623',
    '--chart-2': '#A3E635',
    '--chart-3': '#22D3EE',
    '--chart-4': '#A78BFA',
    '--chart-5': '#F472B6',
    '--series-1': '#F5A623',
    '--series-2': '#A3E635',
    '--series-3': '#22D3EE',
    '--series-4': '#A78BFA',
    '--series-5': '#F472B6',
    '--sidebar': '#0B111D',
    '--sidebar-foreground': '#E6EBF3',
    '--sidebar-primary': '#F94AD3',
    '--sidebar-primary-foreground': '#0F1624',
    '--sidebar-accent': '#202C43',
    '--sidebar-accent-foreground': '#E6EBF3',
    '--sidebar-border': '#243049',
    '--sidebar-ring': '#F94AD3',
    '--profit': '#3DDF7D',
    '--profit-foreground': '#0F1624',
    '--loss': '#FF5E5E',
    '--loss-foreground': '#0F1624',
    '--buy': '#5EA1FF',
    '--buy-foreground': '#0F1624',
    '--sell': '#FE973B',
    '--sell-foreground': '#0F1624',
    '--canvas': '#0B111D',
    '--surface': '#0F1624',
    '--raised': '#162033',
    '--pressed': '#202C43',
    '--overlay': '#1A2436',
    '--line': '#243049',
    '--line-strong': '#33425E',
    '--edge': '#5C6B86',
    '--grid': '#141D2D',
    '--text-2': '#A6B2C4',
    '--text-3': '#7F8CA3',
    '--ink': '#E6EBF3',
    '--on-ink': '#0F1624',
    '--brand': '#F94AD3',
    '--on-brand': '#0F1624',
    '--brand-soft': '#401035',
    '--warning': '#F9C635',
    '--info': '#6EC3EB',
    '--on-fill': '#0F1624',
    '--profit-soft': '#0A371B',
    '--loss-soft': '#491414',
    '--buy-soft': '#0E2648',
    '--sell-soft': '#412308',
    '--warning-soft': '#3A2C01',
    '--series-amber': '#F5A623',
    '--series-lime': '#A3E635',
    '--series-cyan': '#22D3EE',
    '--series-violet': '#A78BFA',
    '--series-pink': '#F472B6',
  },
  '.analyzer': {
    '--background': '#0F1624',
    '--foreground': '#E6EBF3',
    '--card': '#0F1624',
    '--card-foreground': '#E6EBF3',
    '--popover': '#1A2436',
    '--popover-foreground': '#E6EBF3',
    '--primary': '#E6EBF3',
    '--primary-foreground': '#0F1624',
    '--secondary': '#162033',
    '--secondary-foreground': '#E6EBF3',
    '--muted': '#162033',
    '--muted-foreground': '#A6B2C4',
    '--accent': '#162033',
    '--accent-foreground': '#E6EBF3',
    '--destructive': '#FF7C7C',
    '--destructive-foreground': '#0F1624',
    '--border': '#243049',
    '--input': '#5C6B86',
    '--ring': '#6CE6F1',
    '--chart-1': '#F5A623',
    '--chart-2': '#A3E635',
    '--chart-3': '#22D3EE',
    '--chart-4': '#A78BFA',
    '--chart-5': '#F472B6',
    '--series-1': '#F5A623',
    '--series-2': '#A3E635',
    '--series-3': '#22D3EE',
    '--series-4': '#A78BFA',
    '--series-5': '#F472B6',
    '--sidebar': '#0B111D',
    '--sidebar-foreground': '#E6EBF3',
    '--sidebar-primary': '#6CE6F1',
    '--sidebar-primary-foreground': '#0F1624',
    '--sidebar-accent': '#202C43',
    '--sidebar-accent-foreground': '#E6EBF3',
    '--sidebar-border': '#243049',
    '--sidebar-ring': '#6CE6F1',
    '--profit': '#57E88B',
    '--profit-foreground': '#0F1624',
    '--loss': '#FF7C7C',
    '--loss-foreground': '#0F1624',
    '--buy': '#94B4FF',
    '--buy-foreground': '#0F1624',
    '--sell': '#FFA351',
    '--sell-foreground': '#0F1624',
    '--canvas': '#0B111D',
    '--surface': '#0F1624',
    '--raised': '#162033',
    '--pressed': '#202C43',
    '--overlay': '#1A2436',
    '--line': '#243049',
    '--line-strong': '#33425E',
    '--edge': '#5C6B86',
    '--grid': '#141D2D',
    '--text-2': '#A6B2C4',
    '--text-3': '#7F8CA3',
    '--ink': '#E6EBF3',
    '--on-ink': '#0F1624',
    '--brand': '#6CE6F1',
    '--on-brand': '#0F1624',
    '--brand-soft': '#003E44',
    '--warning': '#FACF4E',
    '--info': '#4DB0F7',
    '--on-fill': '#0F1624',
    '--profit-soft': '#03432F',
    '--loss-soft': '#53242D',
    '--buy-soft': '#1E345E',
    '--sell-soft': '#4F2F16',
    '--warning-soft': '#443A10',
    '--series-amber': '#F5A623',
    '--series-lime': '#A3E635',
    '--series-cyan': '#22D3EE',
    '--series-violet': '#A78BFA',
    '--series-pink': '#F472B6',
  },
}

const STYLES = readFileSync(path.join(__dirname, 'index.css'), 'utf-8')

/** The declarations of the first top-level block for a selector. */
function block(selector: string): Map<string, string> {
  const escaped = selector.replace(/[.[\]"()]/g, '\\$&')
  const found = new RegExp(`^${escaped} \\{([^}]*)\\}`, 'm').exec(STYLES)
  expect(found, `${selector} block`).not.toBeNull()
  const declarations = new Map<string, string>()
  for (const line of (found?.[1] ?? '').split(';')) {
    const [name, ...value] = line.split(':')
    if (name.trim().startsWith('--')) declarations.set(name.trim(), value.join(':').trim())
  }
  return declarations
}

/** oklch(L C H) to the sRGB channels 0 to 255, by the OKLab matrices. */
function oklchToRgb(value: string): [number, number, number] {
  const parts = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)
  expect(parts, `${value} is oklch(L C H)`).not.toBeNull()
  const [L, C, H] = (parts ?? []).slice(1).map(Number)
  const a = C * Math.cos((H * Math.PI) / 180)
  const b = C * Math.sin((H * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  const encode = (x: number) =>
    x <= 0.0031308 ? 12.92 * x : 1.055 * Math.max(x, 0) ** (1 / 2.4) - 0.055
  const [r, g, bl] = linear.map((x) => Math.round(Math.min(1, Math.max(0, encode(x))) * 255))
  return [r, g, bl]
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

describe('the theme colour tokens', () => {
  it.each(Object.keys(EXPECTED))('gives %s every colour in the palette', (selector) => {
    const declared = block(selector)
    for (const [name, hex] of Object.entries(EXPECTED[selector])) {
      const value = declared.get(name)
      expect(value, `${name} in ${selector}`).toMatch(/^oklch\(/)
      const got = oklchToRgb(value ?? '')
      const want = hexToRgb(hex)
      for (let i = 0; i < 3; i++) {
        expect(
          Math.abs(got[i] - want[i]),
          `${name} in ${selector}: ${got} for ${hex}`
        ).toBeLessThanOrEqual(1)
      }
    }
  })

  it('holds the comparison series the chart hands out, in the same order', () => {
    const names = ['amber', 'lime', 'cyan', 'violet', 'pink']
    for (const selector of Object.keys(EXPECTED)) {
      const declared = block(selector)
      names.forEach((name, i) => {
        const got = oklchToRgb(declared.get(`--series-${name}`) ?? '')
        const want = hexToRgb(COMPARISON_PALETTE[i])
        for (let c = 0; c < 3; c++) expect(Math.abs(got[c] - want[c])).toBeLessThanOrEqual(1)
      })
    }
  })

  it('draws every look with solid rules; Analyzer is told apart by its accent and strip', () => {
    expect(block('.analyzer').get('--rule-style')).toBe('solid')
    expect(block(':root').get('--rule-style')).toBe('solid')
    expect(block('.dark').get('--rule-style')).toBe('solid')
  })

  it('offers Violet and Ink beside the default Magenta, and no retired accent', () => {
    expect(block('[data-theme="violet"]:not(.analyzer)').get('--brand')).toMatch(/^oklch\(/)
    expect(block('[data-theme="violet"].dark:not(.analyzer)').get('--brand')).toMatch(/^oklch\(/)
    expect(block('[data-theme="ink"]:not(.analyzer)').get('--brand')).toBe('var(--ink)')
    for (const retired of ['green', 'blue', 'orange', 'zinc', 'slate', 'gray', 'neutral']) {
      expect(STYLES).not.toContain(`[data-theme="${retired}"]`)
    }
  })

  it("prints each Profile accent swatch in its accent's own colour, light and dark", () => {
    // Profile.tsx writes each swatch and the hex beside it as literal hex,
    // because the swatch shows the accent the Live look would draw rather than
    // the one in force; the stylesheet holds the same colours as oklch.
    const PROFILE = readFileSync(path.join(__dirname, 'pages', 'Profile.tsx'), 'utf-8')
    const list = /const ACCENT_COLORS[\s\S]*?\n\]\n/.exec(PROFILE)?.[0] ?? ''
    const accents = [
      ...list.matchAll(/value: '(\w+)',[\s\S]*?color: '([^']*)',\s*hex: \{([^}]*)\}/g),
    ].map(([, value, swatch, hexes]) => ({
      value,
      swatch,
      hex: Object.fromEntries(
        [...hexes.matchAll(/(\w+): '(#[0-9A-Fa-f]{6})'/g)].map(([, look, hex]) => [look, hex])
      ),
    }))
    expect(accents.map((a) => a.value)).toEqual(['magenta', 'violet', 'ink'])

    // The block that sets each accent's --brand in a look, and the look's own
    // block for a --brand that names another token.
    const LOOK = { light: ':root', dark: '.dark', analyzer: '.analyzer' } as const
    const BRAND: Record<string, Partial<Record<keyof typeof LOOK, string>>> = {
      magenta: { light: ':root', dark: '.dark' },
      violet: {
        light: '[data-theme="violet"]:not(.analyzer)',
        dark: '[data-theme="violet"].dark:not(.analyzer)',
      },
      ink: {
        light: '[data-theme="ink"]:not(.analyzer)',
        dark: '[data-theme="ink"]:not(.analyzer)',
      },
    }
    const colourOf = (look: keyof typeof LOOK, value: string): string => {
      const named = /^var\((--[\w-]+)\)$/.exec(value)
      return named ? (block(LOOK[look]).get(named[1]) ?? '') : value
    }

    for (const accent of accents) {
      expect(Object.keys(accent.hex), accent.value).toEqual(
        expect.arrayContaining(['light', 'dark'])
      )
      for (const [look, hex] of Object.entries(accent.hex)) {
        const key = look as keyof typeof LOOK
        // Only a swatch drawn in bg-ink prints an Analyzer hex: Analyzer's own ink.
        if (key === 'analyzer') expect(accent.swatch, `${accent.value} in Analyzer`).toBe('bg-ink')
        const declared =
          key === 'analyzer'
            ? 'var(--ink)'
            : (block(BRAND[accent.value][key] ?? '').get('--brand') ?? '')
        const got = oklchToRgb(colourOf(key, declared))
        const want = hexToRgb(hex)
        for (let c = 0; c < 3; c++) {
          expect(
            Math.abs(got[c] - want[c]),
            `${accent.value} ${look}: ${got} for ${hex}`
          ).toBeLessThanOrEqual(1)
        }
      }
      // A swatch drawn in literal hex draws the very colours it prints.
      const light = /(?:^| )bg-\[(#[0-9A-Fa-f]{6})\]/.exec(accent.swatch)?.[1]
      const dark = /dark:bg-\[(#[0-9A-Fa-f]{6})\]/.exec(accent.swatch)?.[1]
      if (accent.swatch !== 'bg-ink') {
        expect(light?.toUpperCase(), `${accent.value} swatch`).toBe(accent.hex.light.toUpperCase())
        expect(dark?.toUpperCase(), `${accent.value} dark swatch`).toBe(
          accent.hex.dark.toUpperCase()
        )
      }
    }
  })

  it('never lets a Live accent reach Analyzer', () => {
    const selectors = [...STYLES.matchAll(/^(\[data-theme=[^{]*)\{/gm)].map((m) => m[1].trim())
    expect(selectors.length).toBeGreaterThan(0)
    for (const selector of selectors) expect(selector).toContain(':not(.analyzer)')
  })

  it('exposes the colour roles and the radius scale to Tailwind', () => {
    const theme = /@theme inline \{([^}]*)\}/.exec(STYLES)?.[1] ?? ''
    for (const name of [
      'brand',
      'brand-soft',
      'canvas',
      'raised',
      'line',
      'edge',
      'text-2',
      'text-3',
      'profit',
      'buy-soft',
      'series-amber',
    ]) {
      expect(theme).toContain(`--color-${name}: var(--${name});`)
    }
    expect(theme).toContain('--radius-sm: 6px;')
    expect(theme).toContain('--radius-md: 8px;')
    expect(theme).toContain('--radius-lg: 10px;')
    expect(theme).toContain('--radius-xl: 14px;')
  })
})
