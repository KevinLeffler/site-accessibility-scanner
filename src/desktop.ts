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

export interface FetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  html?: string | null;
  bytes: number;
  error?: string | null;
  /** Cookies the server set, without values: "name|secure|httponly|samesite=lax|persistent". */
  cookies?: string[];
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
