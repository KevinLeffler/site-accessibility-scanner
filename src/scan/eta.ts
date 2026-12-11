// The "time to go" on the scan screen. Pages and links take very different times: a page is
// downloaded and checked (about 2 seconds each), a link only needs an answer, one per turn
// under the speed limit, and most links are checked after the pages. So the two are worked
// out apart and added: pages left x recent time per page, plus links left x the current gap
// between requests.

/** Pages kept for "recent time per page". */
const RECENT = 30;
/** How quickly the shown time follows a new estimate (ms): slower = steadier. */
const FOLLOW_MS = 30_000;

export interface EtaParts {
  pagesLeft: number;
  /** Recent time per page in ms; null until a few pages are done. */
  msPerPage: number | null;
  linksLeft: number;
  /** The gap between requests to the site right now, in ms (1000 / requests per second). */
  gapMs: number;
}

/** Pages left x time per page, plus links left x the gap between requests. Null while the time per page is not known. */
export function timeLeft(p: EtaParts): number | null {
  const pages = Math.max(0, p.pagesLeft);
  const links = Math.max(0, p.linksLeft);
  if (pages > 0 && p.msPerPage == null) return null;
  return pages * (p.msPerPage ?? 0) + links * Math.max(0, p.gapMs);
}

/** Recent time per page: the average time between the last pages finished (scan time, not paused time). */
export class PageClock {
  private last: number | null = null;
  private gaps: number[] = [];
  /** A page finished at this moment of scan time (time the scan ran, without pauses). */
  done(at: number): void {
    if (this.last != null && at >= this.last) {
      this.gaps.push(at - this.last);
      if (this.gaps.length > RECENT) this.gaps.shift();
    }
    this.last = at;
  }
  get msPerPage(): number | null {
    if (this.gaps.length < 3) return null;
    return this.gaps.reduce((a, b) => a + b, 0) / this.gaps.length;
  }
}

/**
 * Keeps the shown time steady: it counts down by itself, and moves toward each new estimate
 * a little at a time (fully after FOLLOW_MS), so one slow or quick page does not make it jump.
 */
export class SteadyEta {
  private shown: { at: number; ms: number } | null = null;
  next(raw: number | null, now: number): number | null {
    if (raw == null) {
      this.shown = null;
      return null;
    }
    if (!this.shown) {
      this.shown = { at: now, ms: raw };
      return raw;
    }
    const dt = Math.max(0, now - this.shown.at);
    const expected = Math.max(0, this.shown.ms - dt);
    const k = Math.min(1, dt / FOLLOW_MS);
    const ms = Math.max(0, expected + (raw - expected) * k);
    this.shown = { at: now, ms };
    return ms;
  }
}
