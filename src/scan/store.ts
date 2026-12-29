// Saved reports. In the desktop app they are compressed files in the app's
// data folder (no size limit); in a plain browser they use localStorage.
// Reports are always saved in the light-weight packed form.
import type { Report, ScanSettings } from '../shared/types';
import { DEFAULT_SETTINGS } from '../shared/types';
import { finalizeReport, groupProblems, NO_SCORE, overallScore, pagesChecked, scoreCategories, siteName } from '../shared/report';
import { isPacked, packReport, unpackReport } from '../shared/pack';
import { call, isDesktop } from '../desktop';

const INDEX = 'sitescan.index';
const PREFIX = 'sitescan.report.';
const SETTINGS = 'sitescan.settings';

export interface ReportSummary {
  id: string;
  site: string;
  target: string;
  mode: Report['source']['mode'];
  createdAt: string;
  pages: number;
  score: number;
  problems: number;
  sizeBytes?: number;
}

export function summarize(r: Report): ReportSummary {
  const problems = groupProblems(r);
  return {
    id: r.id,
    site: siteName(r),
    target: r.source.target,
    mode: r.source.mode,
    createdAt: r.createdAt,
    pages: r.pages.length,
    score: pagesChecked(r) ? overallScore(scoreCategories(r, problems)) : NO_SCORE,
    problems: problems.filter((p) => p.kind === 'violation').length,
  };
}

let indexCache: ReportSummary[] | null = null;

/** Reads the list of saved reports again next time (another copy of the app may have saved one). */
export function forgetReportList() {
  indexCache = null;
}

export async function listReports(): Promise<ReportSummary[]> {
  if (indexCache) return indexCache;
  try {
    indexCache = JSON.parse(isDesktop ? await call<string>('report_index') : localStorage.getItem(INDEX) || '[]');
  } catch {
    indexCache = [];
  }
  return indexCache!;
}

const memo = new Map<string, Report>();

export async function loadReport(id: string): Promise<Report | null> {
  if (memo.has(id)) return memo.get(id)!;
  try {
    const raw = isDesktop ? await call<string | null>('report_load', { id }) : localStorage.getItem(PREFIX + id);
    if (!raw) return null;
    const r = parseReport(raw);
    memo.clear();
    memo.set(id, r);
    return r;
  } catch {
    return null;
  }
}

/** Saves a report. Returns the stored size in bytes, or -1 if it failed. */
export async function saveReport(r: Report): Promise<number> {
  const index = (await listReports()).filter((s) => s.id !== r.id);
  const summary = summarize(r);
  index.unshift(summary);
  const data = JSON.stringify(packReport(r));
  memo.set(r.id, r);
  if (isDesktop) {
    try {
      // Compressed files are roughly a fifth of this; good enough for the list.
      summary.sizeBytes = Math.round(data.length / 5);
      const size = await call<number>('report_save', { id: r.id, json: data, index: JSON.stringify(index) });
      indexCache = index;
      return size;
    } catch {
      return -1;
    }
  }
  summary.sizeBytes = data.length;
  for (;;) {
    try {
      localStorage.setItem(PREFIX + r.id, data);
      localStorage.setItem(INDEX, JSON.stringify(index));
      indexCache = index;
      return data.length;
    } catch {
      const victim = index.length > 1 ? index.pop() : undefined;
      if (!victim) return -1;
      localStorage.removeItem(PREFIX + victim.id);
    }
  }
}

export async function deleteReport(id: string) {
  const index = (await listReports()).filter((s) => s.id !== id);
  memo.delete(id);
  indexCache = index;
  if (isDesktop) await call('report_delete', { id, index: JSON.stringify(index) });
  else {
    localStorage.removeItem(PREFIX + id);
    localStorage.setItem(INDEX, JSON.stringify(index));
  }
}

export function loadSettings(): ScanSettings {
  try {
    const s = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS) || '{}') } as ScanSettings & { added?: string[] };
    // Areas added in later versions are switched on once for people with older settings.
    for (const c of ['ai'] as const) if (!s.added?.includes(c)) { if (!s.categories.includes(c)) s.categories = [...s.categories, c]; s.added = [...(s.added ?? []), c]; }
    return s;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: ScanSettings) {
  try {
    localStorage.setItem(SETTINGS, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/** Reads a report file (packed or not) and checks it really is a report. */
export function parseReport(text: string): Report {
  let r = JSON.parse(text);
  if (isPacked(r)) r = unpackReport(r);
  if (!r || r.format !== 'site-scan-report' || !Array.isArray(r.pages)) throw new Error('This file is not a Site Accessibility Scanner report.');
  r.settings = { ...DEFAULT_SETTINGS, ...(r.settings || {}) };
  r.linkStatus = r.linkStatus || {};
  r.notes = r.notes || [];
  return finalizeReport(r);
}

/** The light-weight file for "Save report". */
export function reportFileText(r: Report): string {
  return JSON.stringify(packReport(r));
}
