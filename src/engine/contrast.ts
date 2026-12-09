// Works out text contrast where the main checker gives up ("needs review"), so those
// elements become a pass or a real problem instead of a manual review.
// It finds the solid background colour behind the element by walking up the page.
// Background pictures, gradients and see-through layers still need a person.

type RGBA = [number, number, number, number];

function parse(c: string): RGBA | null {
  const m = /^rgba?\(([^)]+)\)$/.exec(c.trim());
  if (!m) return null;
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (p.length < 3 || p.some((x) => Number.isNaN(x))) return null;
  return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
}

/** Paints colour `top` over solid colour `under`. */
function over(top: RGBA, under: RGBA): RGBA {
  const a = top[3];
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
}

function lum([r, g, b]: RGBA): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function ratio(a: RGBA, b: RGBA): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const hex = (c: RGBA) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

/** The solid colour behind an element, or null when a picture, gradient or fade is in the way. */
function background(el: Element): RGBA | null {
  const layers: RGBA[] = [];
  for (let e: Element | null = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
    if (parseFloat(cs.opacity) < 1) return null;
    const bg = parse(cs.backgroundColor);
    if (!bg) return null;
    if (bg[3] > 0) layers.push(bg);
    if (bg[3] >= 1) break;
  }
  let base: RGBA = [255, 255, 255, 1]; // a page with no background colour shows white
  for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
  return base;
}

export interface ContrastVerdict {
  pass: boolean;
  note: string;
}

/**
 * Decides one element. `level` is 'AA' (4.5:1, large text 3:1) or 'AAA' (7:1, large 4.5:1).
 * Icons made of symbols are judged as graphics: 3:1 (WCAG 1.4.11).
 * Returns null when it still cannot be told without looking.
 */
export function judgeContrast(el: Element, level: 'AA' | 'AAA', icon: boolean): ContrastVerdict | null {
  const bg = background(el);
  const cs = getComputedStyle(el);
  const fgRaw = parse(cs.color);
  if (!bg || !fgRaw) return null;
  if (cs.textShadow && cs.textShadow !== 'none') return null;
  const fg = fgRaw[3] < 1 ? over(fgRaw, bg) : fgRaw;
  const size = parseFloat(cs.fontSize);
  const large = size >= 24 || (size >= 18.66 && parseInt(cs.fontWeight) >= 700);
  const need = icon ? 3 : level === 'AAA' ? (large ? 4.5 : 7) : large ? 3 : 4.5;
  const r = Math.round(ratio(fg, bg) * 100) / 100;
  return {
    pass: r >= need,
    note: `Contrast ${r}:1, needs ${need}:1 (${hex(fg)} on ${hex(bg)}, background worked out from the page behind it)${icon ? ' - icon, judged as a graphic' : ''}`,
  };
}
