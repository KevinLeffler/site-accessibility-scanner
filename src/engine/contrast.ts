// Works out text contrast where the main checker gives up ("needs review"), so those
// elements become a pass or a real problem instead of a manual review.
// It finds the solid background colour behind the element by walking up the page.
// Colour fades (gradients) are judged at each of their colours. Background pictures and
// see-through layers still need a person.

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

/**
 * The colours of a background made of colour fades only (linear-gradient and the like, no
 * picture): every colour stop. null when there is a picture, or a colour this cannot read.
 */
function gradientStops(image: string): RGBA[] | null {
  if (/url\(|image-set\(|element\(|paint\(/i.test(image)) return null;
  if (!/gradient\(/i.test(image)) return null;
  const found = image.match(/rgba?\([^)]+\)/g) ?? [];
  // A colour written another way (color(), oklch(), a colour name) cannot be read here.
  const rest = image.replace(/rgba?\([^)]+\)/g, '').replace(/(repeating-)?(linear|radial|conic)-gradient|\b(to|at|from|in|top|bottom|left|right|center|circle|ellipse|closest-side|closest-corner|farthest-side|farthest-corner|srgb|deg|rad|turn|grad|px|em|rem|vw|vh)\b|[\d.,%()\s+-]/gi, '');
  if (rest || !found.length) return null;
  const stops = found.map(parse);
  return stops.every(Boolean) ? (stops as RGBA[]) : null;
}

const MAX_BACKGROUNDS = 16;

/**
 * The solid colours that can be behind an element: one, or a few when a colour fade is in
 * the stack (each of its colour stops is tried). null when a picture or a see-through
 * layer is in the way, or there are too many to try.
 */
function backgrounds(el: Element): RGBA[] | null {
  // From the element down to the page: each layer is the colours it can have at one spot.
  const layers: RGBA[][] = [];
  for (let e: Element | null = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (parseFloat(cs.opacity) < 1) return null;
    let solid = false;
    if (cs.backgroundImage && cs.backgroundImage !== 'none') {
      const stops = gradientStops(cs.backgroundImage);
      if (!stops) return null;
      layers.push(stops); // the fade is painted over the element's own background colour
      solid = stops.every((c) => c[3] >= 1);
    }
    const bg = parse(cs.backgroundColor);
    if (!bg) return null;
    if (bg[3] > 0 && !solid) layers.push([bg]);
    if (solid || bg[3] >= 1) break;
  }
  let bases: RGBA[] = [[255, 255, 255, 1]]; // a page with no background colour shows white
  for (let i = layers.length - 1; i >= 0; i--) {
    bases = layers[i].flatMap((c) => bases.map((b) => over(c, b)));
    if (bases.length > MAX_BACKGROUNDS) return null;
  }
  return bases;
}

/**
 * Text for screen readers only: cut down to one dot with clip or a 1px box, so no sighted
 * person reads it and its colours do not matter.
 */
export function clippedAway(el: Element): boolean {
  for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
    const cs = getComputedStyle(a);
    if (/^rect\((0|1px)/.test(cs.clip) || /inset\(50%|circle\(0/.test(cs.clipPath)) return true;
    const r = a.getBoundingClientRect();
    if (r.width <= 1 && r.height <= 1 && /hidden|clip/.test(cs.overflow)) return true;
  }
  return false;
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
  const bgs = backgrounds(el);
  const cs = getComputedStyle(el);
  const fgRaw = parse(cs.color);
  if (!bgs || !fgRaw) return null;
  if (cs.textShadow && cs.textShadow !== 'none') return null;
  const size = parseFloat(cs.fontSize);
  const large = size >= 24 || (size >= 18.66 && parseInt(cs.fontWeight) >= 700);
  const need = icon ? 3 : level === 'AAA' ? (large ? 4.5 : 7) : large ? 3 : 4.5;
  // Over a colour fade the text sits on a range of colours: judged at its worst spot. It
  // passes when every colour passes and fails when every colour fails; in between, the
  // text may sit on the good part only, so a person has to look.
  const tries = bgs.map((bg) => {
    const fg = fgRaw[3] < 1 ? over(fgRaw, bg) : fgRaw;
    return { fg, bg, r: Math.round(ratio(fg, bg) * 100) / 100 };
  });
  const worst = tries.reduce((a, b) => (b.r < a.r ? b : a));
  const best = tries.reduce((a, b) => (b.r > a.r ? b : a));
  if (worst.r < need && best.r >= need) return null;
  return {
    pass: worst.r >= need,
    note: `Contrast ${worst.r}:1, needs ${need}:1 (${hex(worst.fg)} on ${hex(worst.bg)}, background worked out from the page behind it${bgs.length > 1 ? ', at the worst spot of its colour fade' : ''})${icon ? ' - icon, judged as a graphic' : ''}`,
  };
}
