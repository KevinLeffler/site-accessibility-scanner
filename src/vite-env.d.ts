/// <reference types="vite/client" />

/** The app version from package.json, set at build time. */
declare const __APP_VERSION__: string;

declare module 'nspell' {
  const nspell: (aff: string, dic: string) => { correct(w: string): boolean; suggest(w: string): string[]; add(w: string): unknown };
  export default nspell;
}
