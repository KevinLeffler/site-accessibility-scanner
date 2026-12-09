/// <reference types="vite/client" />

declare module 'nspell' {
  const nspell: (aff: string, dic: string) => { correct(w: string): boolean; suggest(w: string): string[]; add(w: string): unknown };
  export default nspell;
}
