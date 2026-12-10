# Site Accessibility Scanner -- project rules

Free, open-source website scanner (accessibility / WCAG / ADA plus general web
problems). It exports a fix list a coding agent can act on. Windows desktop app
(Tauri 2, Rust in `src-tauri/`) with a React + TypeScript UI in `src/`.

## How this app is built -- top rule

- Build only from: the maintainer's own words, public standards (WCAG, ARIA,
  HTML, HTTP, public SEO / privacy guidance) and open-source libraries
  (axe-core etc.).
- Never copy code, rule text, rule ids, wording, logos or screen layouts from
  any other product, open or closed. Write our own words and our own design.
- Private maintainer rules may live in `CLAUDE.local.md` (not in git). Read it
  if it is there; it wins over this file.

## The maintainer's own sites stay out of this repo (2026-12-08)

This repo is meant to be public. Never name the maintainer's businesses or their
sites (domains, shop names, staff) in any file here, in commit messages, tests,
fixtures, docs or code comments. Use `example.com` and made-up words. Real-site
scan notes stay outside the repo (outside this folder, or a scratch folder).
Commits use the GitHub no-reply email, never a business email.

## Every release

- Bump the version in package.json, package-lock.json (2 places), src-tauri/tauri.conf.json and
  src-tauri/Cargo.toml, then `cargo check` (updates Cargo.lock).
- Add an entry for the new version at the top of `WHATS_NEW` in `src/whatsNew.tsx`: the box people
  see once after the update. Anything that changes their results (a score that may drop) goes first,
  with `important: true`. Almost nobody reads the GitHub release notes before updating.

## Traps

- `vite build` alone wipes `dist/engine.js` -- always `npm run build`.
- `Start-Process -ArgumentList` does not quote paths with spaces.
- A new Tauri command goes in THREE places: `generate_handler!` in `main.rs`, the list in
  `src-tauri/build.rs`, and `allow-<name-with-dashes>` in `src-tauri/capabilities/default.json`.
  Miss one and the app refuses the command when it runs (only the main window may call commands).
- Never use port 8765 (taken on the maintainer's machine). Tests use 8800+.
- Desktop tests run in their own data folder so they never touch the maintainer's real
  reports or a running scan.
- Desktop tests start the app with `SITESCAN_TEST_WINDOWS=offscreen` (see `test/signin-check.mjs`):
  its windows then open off the screen and never come to the front. Never start the app from
  a test without it: a window that takes the screen locks the maintainer out of their work.
  A desktop test also runs `test/window-watch.ps1` next to the app (see `test/tool-check.mjs`) and fails
  if any window of the app or its browser parts was on the screen or in front. Do not click
  "Stop and see results" in a desktop test: its "are you sure" box is a real box on the screen.
