import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Category, Severity } from '../shared/types';
import { SEVERITY_INFO } from '../shared/types';
import { call, isDesktop } from '../desktop';

// ---------- routing (hash based, so it works as plain static files) ----------

export function useRoute(): string[] {
  const read = () => (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean).map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function go(path: string) {
  location.hash = '#/' + path;
}

// ---------- toast ----------

const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(''), 2200);
    return () => clearTimeout(t);
  }, [msg]);
  return (
    <ToastCtx.Provider value={setMsg}>
      {children}
      <div aria-live="polite" className="sr-only">{msg}</div>
      {msg && <div className="toast" aria-hidden="true">{msg}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------- files & clipboard ----------

export function downloadText(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Desktop: "Save as" box. Browser: a normal download. Returns false if cancelled. */
export async function saveFile(name: string, text: string, type = 'text/plain'): Promise<boolean> {
  if (isDesktop) return !!(await call<string | null>('save_text_as', { name, content: text }));
  downloadText(name, text, type);
  return true;
}

/** Desktop: "Choose a folder" box, then writes every file there. Browser: one download
 *  per file. Returns the folder (desktop), '' (browser) or null if cancelled. */
export async function saveFiles(files: { name: string; content: string; type?: string }[]): Promise<string | null> {
  if (isDesktop) return call<string | null>('save_files_to_folder', { files: files.map(({ name, content }) => ({ name, content })) });
  for (const f of files) downloadText(f.name, f.content, f.type);
  return '';
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function CopyButton({ text, label = 'Copy', done = 'Copied', className = 'btn btn-sm' }: { text: string | (() => string); label?: string; done?: string; className?: string }) {
  const toast = useToast();
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        const ok = await copyText(typeof text === 'function' ? text() : text);
        toast(ok ? done : 'Could not copy. Select the text and press Ctrl+C.');
      }}
    >
      <Icon name="copy" /> {label}
    </button>
  );
}

// ---------- badges ----------

export function SevBadge({ sev, review }: { sev: Severity; review?: boolean }) {
  if (review) return <span className="badge sev-review">Check</span>;
  return <span className={`badge sev-${sev}`}>{SEVERITY_INFO[sev].label}</span>;
}

export const SEV_COLOR: Record<Severity, string> = {
  critical: 'var(--critical)',
  serious: 'var(--serious)',
  moderate: 'var(--moderate)',
  minor: 'var(--minor)',
};

export const CAT_COLOR: Record<Category, string> = {
  accessibility: '#2dd4bf',
  links: '#ff7a90',
  search: '#6cb6ff',
  standards: '#c4b5fd',
  compatibility: '#fbbf24',
  usability: '#86efac',
  privacy: '#f9a8d4',
  ai: '#a5b4fc',
};

export function scoreColor(score: number): string {
  if (score < 0) return 'var(--critical)'; // no page could be checked
  if (score >= 90) return 'var(--good)';
  if (score >= 80) return 'var(--accent)';
  if (score >= 65) return 'var(--moderate)';
  if (score >= 50) return 'var(--serious)';
  return 'var(--critical)';
}

export function scoreWords(score: number): string {
  if (score >= 90) return 'In good shape';
  if (score >= 80) return 'A few fixes needed';
  if (score >= 65) return 'Needs work';
  if (score >= 50) return 'Many problems';
  return 'Serious problems';
}

// ---------- icons (simple line icons, drawn here so nothing loads from outside) ----------

const PATHS: Record<string, string> = {
  monitor: 'M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 14.5v-9ZM9 20h6M12 16v4',
  laptop: 'M5 6.5A1.5 1.5 0 0 1 6.5 5h11A1.5 1.5 0 0 1 19 6.5V15H5V6.5ZM2.5 18.5h19',
  tablet: 'M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19.5v-15ZM11 18h2',
  phone: 'M8 3.5A1.5 1.5 0 0 1 9.5 2h5A1.5 1.5 0 0 1 16 3.5v17a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 20.5v-17ZM11.5 19h1',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z',
  bookmark: 'M6 3h12v18l-6-4-6 4V3Z',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H10l2 2h7.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11Z',
  code: 'm8 8-4 4 4 4m8-8 4 4-4 4M14 5l-4 14',
  file: 'M7 3h7l5 5v13H7V3Zm7 0v5h5',
  copy: 'M9 9h10v12H9V9Zm-4 6H4V3h11v1',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M5 20h14',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Zm7 12 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z',
  chevron: 'm9 5 7 7-7 7',
  trash: 'M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 3',
  book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Zm0 14a2 2 0 0 1 2-2h13',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  shield: 'M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4-4',
  tag: 'M3 12V4h8l10 10-8 8L3 12Zm4.5-4.5h.01',
  device: 'M7 3h10v18H7V3Zm4 15h2',
  hand: 'M8 13V6a1.5 1.5 0 0 1 3 0v5m0-6a1.5 1.5 0 0 1 3 0v6m0-4.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7c-2.5 0-4-1-5.5-3L3 14.5a1.5 1.5 0 0 1 2.4-1.8L8 15',
  lock: 'M6 11h12v10H6V11Zm2 0V7a4 4 0 0 1 8 0v4',
  access: 'M12 4.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM5 8l7 1.5L19 8m-7 1.5V14m0 0-3 7m3-7 3 7',
  upload: 'M12 20V9m0 0-4 4m4-4 4 4M5 4h14',
  mail: 'M3 6h18v12H3V6Zm0 0 9 7 9-7',
  play: 'M7 4v16l13-8L7 4Z',
  stop: 'M6 6h12v12H6z',
  check: 'm5 12 5 5 9-10',
  x: 'M6 6l12 12M18 6 6 18',
  external: 'M14 4h6v6m0-6L10 14M19 14v6H4V5h6',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm7.4 3a7.4 7.4 0 0 0-.1-1.3l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2.2-1.3L14.3 2h-4l-.4 2.4a7.6 7.6 0 0 0-2.2 1.3l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.6l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2.2 1.3l.4 2.4h4l.4-2.4a7.6 7.6 0 0 0 2.2-1.3l2.4 1 2-3.4-2-1.6c.1-.4.1-.9.1-1.3Z',
  save: 'M5 3h11l3 3v15H5V3Zm3 0v5h7V3M8 21v-7h8v7',
  pause: 'M8 5v14M16 5v14',
  folderOpen: 'M3 7V5h6l2 2h8v3M3 7v12h15l3-9H6l-3 9',
};

export function Icon({ name, size = 18, className }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className} focusable="false">
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

export const CAT_ICON: Record<Category, string> = {
  accessibility: 'access',
  links: 'link',
  search: 'search',
  standards: 'code',
  compatibility: 'device',
  usability: 'hand',
  privacy: 'lock',
  ai: 'sparkle',
};

export function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}
