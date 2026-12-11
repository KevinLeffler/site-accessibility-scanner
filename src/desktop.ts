// Bridge to the Rust side of the desktop app. In a plain browser these
// calls are not available and the app falls back to browser-only features.
import { invoke } from '@tauri-apps/api/core';

export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** The computer's system, for wording ("Windows starts the scan..."). */
export const osName: 'Windows' | 'Mac' | 'Linux' =
  typeof navigator === 'undefined' || /Windows/i.test(navigator.userAgent) ? 'Windows' : /Mac/i.test(navigator.userAgent) ? 'Mac' : 'Linux';

export function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktop) return Promise.reject(new Error('This needs the desktop app.'));
  return invoke<T>(cmd, args);
}

export const appVersion = __APP_VERSION__;
/** Tip jar for people who want to say thanks. */
export const supportUrl = 'https://ko-fi.com/kevinleffler';
export const releasesUrl ='https://github.com/KevinLeffler/site-accessibility-scanner/releases';
/** GitHub's "new issue" page with our problem form, version and computer already filled in. */
export const reportProblemUrl =
  'https://github.com/KevinLeffler/site-accessibility-scanner/issues/new?' +
  new URLSearchParams({ template: 'problem.yml', version: appVersion + (isDesktop ? '' : ' (browser preview)'), system: osName }).toString();

/** Opens a web address in the computer's own browser. The app window cannot open
 *  new tabs, so in the desktop app every outside link goes through here. */
export function openWeb(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  if (isDesktop) void invoke('open_url', { url }).catch(() => {});
  else window.open(url, '_blank', 'noopener');
}

/** Sends every click on an outside link to the computer's browser. */
export function catchOutsideLinks() {
  if (!isDesktop) return;
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || !/^https?:\/\//i.test(a.href) || a.origin === location.origin) return;
    e.preventDefault();
    openWeb(a.href);
  });
}

export interface FetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  html?: string | null;
  bytes: number;
  error?: string | null;
  /** Cookies the server set, without values: "name|secure|httponly|samesite=lax|persistent". */
  cookies?: string[];
  /** How long the page took to download, in milliseconds, without waits under the speed limit. 0 = not timed. */
  ms?: number;
}

/** A sign-in saved for a website. No secrets: the app keeps the cookies in its own browser profile. */
export interface SavedSignIn {
  /** Site names without "www." */
  hosts: string[];
  /** The page the sign-in window was showing when it was saved. */
  page: string;
  /** Seconds since 1970. */
  at: number;
  /** Only a signed-in visitor gets `page`, so the app can tell when the sign-in ends. */
  proven: boolean;
  /** Where a visitor who is not signed in ends up when asking for `page` (the sign-in page). */
  gate?: string | null;
}

export interface SignInOutcome {
  result: 'proven' | 'unsure' | 'failed' | 'elsewhere' | 'nocookies';
  saved?: SavedSignIn | null;
}

export interface LinkStatusRow {
  url: string;
  status: number;
  note?: string;
}

export interface EmailSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
  webhook: string;
}

export interface LaunchJob {
  url: string;
  pages: number;
  level: string;
  scope: string;
  email: boolean;
  out?: string | null;
}
