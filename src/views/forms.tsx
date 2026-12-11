import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { Category, ScanSettings } from '../shared/types';
import { CATEGORY_INFO, pageLimit } from '../shared/types';
import { RULES } from '../engine/rules';
import { scanFiles, scanPasted, toSiteFiles, type SiteFile } from '../scan/runner';
import type { QuickJob } from '../scan/controller';
import { isDesktop } from '../desktop';
import { Icon } from '../ui/common';
import { SignInPanel } from './SignInPanel';

async function readEntry(entry: FileSystemEntry, prefix: string, out: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    (file as File & { _path?: string })._path = prefix + file.name;
    out.push(file);
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) {
        if (/^(node_modules|\.git)$/.test(e.name)) continue;
        await readEntry(e, prefix + entry.name + '/', out);
      }
    }
  }
}

export function FilesForm({ settings, onStart }: { settings: ScanSettings; onStart: (j: QuickJob) => void }) {
  const [files, setFiles] = useState<SiteFile[]>([]);
  const [label, setLabel] = useState('');
  const [over, setOver] = useState(false);
  const dirRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    dirRef.current?.setAttribute('webkitdirectory', '');
  }, []);
  const accept = (list: File[], name: string) => {
    const sf = toSiteFiles(list.filter((f) => !/(^|\/)(node_modules|\.git)\//.test((f as File & { webkitRelativePath?: string }).webkitRelativePath || '')));
    setFiles(sf);
    setLabel(name);
  };
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const items = [...e.dataTransfer.items];
    const out: File[] = [];
    const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[];
    if (entries.length) {
      for (const en of entries) await readEntry(en, '', out);
      accept(out, entries.length === 1 ? entries[0].name : `${entries.length} items`);
    } else accept([...e.dataTransfer.files], `${e.dataTransfer.files.length} files`);
  };
  const pages = files.filter((f) => /\.html?$/i.test(f.path));
  return (
    <div className="stack">
      <div className={'dropzone' + (over ? ' over' : '')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
        <div className="big-icon"><Icon name="upload" size={24} /></div>
        <p><b>Drop your website folder here</b></p>
        <p className="muted">Use the folder with the finished .html pages (for built sites this is often called dist, build, out or public). Files stay on this computer.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <label className="btn">
            <Icon name="folder" /> Choose folder
            <input ref={dirRef} type="file" multiple className="sr-only" onChange={(e) => accept([...(e.target.files ?? [])], e.target.files?.[0] ? ((e.target.files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '').split('/')[0] || 'folder' : 'folder')} />
          </label>
          <label className="btn">
            <Icon name="file" /> Choose files
            <input type="file" multiple accept=".html,.htm,.css" className="sr-only" onChange={(e) => accept([...(e.target.files ?? [])], `${e.target.files?.length ?? 0} files`)} />
          </label>
        </div>
      </div>
      {files.length > 0 && (
        <div className="row">
          <div className="grow">
            <b>{label}</b>: {pages.length} page{pages.length === 1 ? '' : 's'} found ({files.length} files).
            {pages.length > pageLimit(settings) && <span className="muted"> The first {settings.maxPages} will be scanned (change the limit in Scan settings).</span>}
            {pages.length === 0 && <span style={{ color: 'var(--serious)' }}> No .html pages in this folder. Pick the folder with the built site.</span>}
          </div>
          <button className="btn btn-primary btn-big" type="button" disabled={!pages.length} onClick={() => onStart({ label, scanType: 'Check site files', run: (host, p, s) => scanFiles(files, label, settings, host, p, s) })}>
            <Icon name="play" /> Scan files
          </button>
        </div>
      )}
    </div>
  );
}

export function PasteForm({ settings, onStart }: { settings: ScanSettings; onStart: (j: QuickJob) => void }) {
  const [html, setHtml] = useState('');
  const [base, setBase] = useState('');
  const [err, setErr] = useState('');
  return (
    <form className="stack" onSubmit={(e) => {
      e.preventDefault();
      if (!html.trim()) return setErr('Paste some HTML first.');
      if (base.trim()) { try { new URL(base.trim()); } catch { return setErr('The page address is not valid. Leave it blank or use https://...'); } }
      setErr('');
      onStart({ label: base || 'Pasted HTML', scanType: 'Check pasted HTML', run: (host, p) => scanPasted(html, base, settings, host, p) });
    }}>
      <label className="field" htmlFor="paste">
        <span className="field-label">Page HTML</span>
        <textarea id="paste" value={html} onChange={(e) => setHtml(e.target.value)} placeholder={'<!DOCTYPE html>\n<html lang="en">\n...'} spellCheck={false} />
        <span className="field-help">Tip: on a live page press Ctrl+U (view source), select all, copy, and paste here.</span>
      </label>
      <label className="field" htmlFor="paste-base">
        <span className="field-label">Page address (optional)</span>
        <input id="paste-base" type="url" value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://www.your-business.com/contact" />
        <span className="field-help">Lets images and styles load, so colour contrast is checked against the real design.</span>
      </label>
      <div role="alert" style={{ color: 'var(--critical)' }}>{err}</div>
      <div><button className="btn btn-primary btn-big" type="submit"><Icon name="play" /> Scan HTML</button></div>
    </form>
  );
}

/** "Most pages to scan": the whole site (no limit), or a number. 0 means no limit. */
export function PageLimitField({ id, value, onChange }: { id: string; value: number; onChange: (v: number) => void }) {
  const [last, setLast] = useState(value > 0 ? value : 500);
  const limited = value > 0;
  return (
    <div className="field">
      <span className="field-label" id={id + '-l'}>Most pages to scan</span>
      <div className="row" style={{ gap: 10 }}>
        <div className="seg" role="group" aria-labelledby={id + '-l'}>
          <button type="button" aria-pressed={!limited} onClick={() => onChange(0)}>Whole site (no limit)</button>
          <button type="button" aria-pressed={limited} onClick={() => onChange(last)}>Set a limit</button>
        </div>
        {limited && (
          <>
            <label htmlFor={id} className="sr-only">Most pages</label>
            <input
              id={id}
              type="number"
              min={1}
              max={1000000}
              value={value}
              onChange={(e) => {
                const v = Math.max(1, Math.min(1000000, Number(e.target.value) || 1));
                setLast(v);
                onChange(v);
              }}
              style={{ maxWidth: 140 }}
            />
            <span className="muted">pages</span>
          </>
        )}
      </div>
      <span className="field-help">
        {limited
          ? 'The scan stops after this many pages.'
          : 'Checks every page it can reach. Big shops can have thousands of pages and take hours; you can pause, and an unfinished scan carries on after a restart.'}
      </span>
    </div>
  );
}

const SPEEDS: { value: number; label: string; help: string }[] = [
  { value: 0.5, label: 'Very gentle', help: '1 request every 2 seconds. For sites behind strict firewalls.' },
  { value: 1, label: 'Gentle', help: '1 request a second. Safe for most shops, including Shopify. Recommended.' },
  { value: 3, label: 'Normal', help: '3 requests a second. For your own server or a staging copy.' },
  { value: 8, label: 'Fast', help: '8 requests a second. Only if you control the server; may get you blocked.' },
];

const WEB_AREAS: Category[] = ['links', 'search', 'ai', 'standards', 'compatibility', 'usability', 'privacy'];

function examples(c: Category): string {
  return Object.values(RULES)
    .filter((r) => r.category === c && !r.wcag3Only)
    .slice(0, 4)
    .map((r) => r.title.replace(/\s*\(.*?\)\s*/g, ' ').trim())
    .join('; ');
}

export function SettingsPanel({ settings, onChange }: { settings: ScanSettings; onChange: (s: ScanSettings) => void }) {
  const set = <K extends keyof ScanSettings>(k: K, v: ScanSettings[K]) => onChange({ ...settings, [k]: v });
  const toggle = (c: Category, on: boolean) => set('categories', on ? [...new Set([...settings.categories, c])] : settings.categories.filter((x) => x !== c));
  const wcag3 = settings.standard === 'wcag3';
  const speed = settings.speed ?? 1;
  return (
    <div className="options">
      <section className="panel stack" aria-labelledby="o-a11y">
        <h2 id="o-a11y">Accessibility</h2>
        <label className="check"><input type="checkbox" checked={settings.categories.includes('accessibility')} onChange={(e) => toggle('accessibility', e.target.checked)} /><span><b>Check accessibility</b><span>{CATEGORY_INFO.accessibility.blurb}.</span></span></label>
        <div>
          <span className="field-label" id="o-std">Rulebook</span>
          <div className="seg" role="group" aria-labelledby="o-std">
            <button type="button" aria-pressed={!wcag3} onClick={() => set('standard', 'wcag22')}>WCAG 2.2</button>
            <button type="button" aria-pressed={wcag3} onClick={() => set('standard', 'wcag3')}>WCAG 3 draft</button>
          </div>
          <span className="field-help">
            {wcag3
              ? 'Runs every WCAG 2.2 check (A, AA and AAA) plus checks from the WCAG 3 working draft (github.com/w3c/wcag3): readable line spacing and line length, justified and all-capital text, pages without headings, visible keyboard focus. Each problem shows its WCAG 3 guideline. WCAG 3 is not law yet.'
              : 'WCAG 2.2 is what ADA demand letters, settlements and the US Department of Justice point to today. Each problem also shows where it fits in the WCAG 3 draft.'}
          </span>
        </div>
        {(
          <div>
            <span className="field-label" id="lvl">Target level</span>
            <div className="seg" role="group" aria-labelledby="lvl">
              {(['A', 'AA', 'AAA'] as const).map((l) => (
                <button key={l} type="button" aria-pressed={settings.wcagLevel === l} onClick={() => set('wcagLevel', l)}>{l}</button>
              ))}
            </div>
            <span className="field-help">Every level (A, AA and AAA) is always checked. The target sets priority: problems above it count as Low, but they stay in the fix plan, because many AAA fixes are free and every fix lowers the error count. AA is the level ADA letters and settlements point to.</span>
          </div>
        )}
        <div className="field">
          <span className="field-label" id="kb-label"><b>Keyboard test</b></span>
          <div className="seg" role="group" aria-labelledby="kb-label">
            {([['all', 'Every page'], ['layouts', 'A few pages per layout'], ['off', 'Off']] as const).map(([v, l]) => (
              <button key={v} type="button" aria-pressed={(settings.keyboard ?? 'all') === v} onClick={() => set('keyboard', v)}>{l}</button>
            ))}
          </div>
          <span className="field-help">
            Works out where the Tab key goes: controls it cannot reach, focus on hidden things, menus that open only with a mouse, skip links that go nowhere. It adds only a moment per page, so by default it runs on every page. "A few pages per layout" tests 3 pages of each template (up to 300 pages). Works best with "Run the page's own scripts" on, because menus and pop-ups use scripts.
          </span>
        </div>
        <label className="check"><input type="checkbox" checked={settings.phone !== false} onChange={(e) => set('phone', e.target.checked)} /><span><b>Check other screen sizes too</b><span>Every page is checked as a full monitor shows it (1920 by 1080), and again at 320px wide, which is a small phone and also a desktop browser zoomed to 400%: that finds pages that scroll sideways. It also runs the full checks on a phone, a tablet (768px) and a small laptop (1280px, also a 1080p laptop set to 150%), to find problems in what only those screens show, such as the menu button.</span></span></label>
        <div className="field">
          <span className="field-label" id="sizes-label"><b>Other screen sizes</b></span>
          <div className="seg" role="group" aria-labelledby="sizes-label">
            {([['layouts', 'A few pages per layout'], ['all', 'Every page']] as const).map(([v, l]) => (
              <button key={v} type="button" disabled={settings.phone === false} aria-pressed={(settings.sizesEvery ? 'all' : 'layouts') === v} onClick={() => set('sizesEvery', v === 'all')}>{l}</button>
            ))}
          </div>
          <span className="field-help">
            Where the full checks run at the small laptop, tablet and phone sizes. "A few pages per layout" (the default) checks 3 pages of each template (up to 300 pages): what only a smaller screen shows, such as the menu button, mostly comes from the template. "Every page" checks all three sizes on every page. It adds a second or two per page. Every page always gets the quick check for sideways scrolling on a phone.
          </span>
        </div>
        <label className="check"><input type="checkbox" checked={settings.pdfs !== false} onChange={(e) => set('pdfs', e.target.checked)} /><span><b>Check PDF files</b><span>Downloads each PDF the site links to (once per scan) and checks it for tags, a language, a title and real text. Files over 20 MB are skipped.</span></span></label>
        <label className="check"><input type="checkbox" checked={settings.bestPractices} onChange={(e) => set('bestPractices', e.target.checked)} /><span><b>Include accessibility best practices</b><span>Extra checks that are good habits but not strict WCAG rules, such as one main landmark and no skipped heading levels.</span></span></label>
      </section>

      <section className="panel stack" aria-labelledby="o-web">
        <h2 id="o-web">Web best practices</h2>
        <p className="muted" style={{ margin: 0 }}>General website problems an AI coding agent can also fix. Each one goes in the report and the fix plan.</p>
        {WEB_AREAS.map((c) => (
          <label className="check" key={c}>
            <input type="checkbox" checked={settings.categories.includes(c)} onChange={(e) => toggle(c, e.target.checked)} />
            <span><b>{CATEGORY_INFO[c].label}</b><span>{CATEGORY_INFO[c].blurb}. For example: {examples(c)}.</span></span>
          </label>
        ))}
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => set('categories', [...new Set([...settings.categories, ...WEB_AREAS])])}>Turn all on</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => set('categories', settings.categories.filter((c) => !WEB_AREAS.includes(c)))}>Turn all off</button>
        </div>
      </section>

      <section className="panel stack" aria-labelledby="o-speed">
        <h2 id="o-speed">Speed limit</h2>
        <p className="muted" style={{ margin: 0 }}>Scanning too fast can make a website or its firewall block you. Slower is safer.</p>
        <div className="seg" role="group" aria-label="Speed limit">
          {SPEEDS.map((sp) => (
            <button key={sp.value} type="button" aria-pressed={speed === sp.value} onClick={() => set('speed', sp.value)}>{sp.label}</button>
          ))}
        </div>
        <span className="field-help">
          {(SPEEDS.find((sp) => sp.value === speed) ?? SPEEDS[1]).help} About {Math.round(speed * 3600).toLocaleString()} pages, links and images an hour. If the site says "too many requests", the scanner slows down by itself and waits before trying again. Links to other websites have their own limit, so they do not slow down your site's scan.
        </span>
      </section>

      <section className="panel stack" aria-labelledby="o-pages">
        <h2 id="o-pages">Pages</h2>
        <PageLimitField id="max" value={settings.maxPages} onChange={(v) => set('maxPages', v)} />
        <label className="check"><input type="checkbox" checked={settings.checkLinks} onChange={(e) => set('checkLinks', e.target.checked)} /><span><b>Check every link</b><span>Test every link, image and file address for errors (needed for Broken links).</span></span></label>
        <label className="check"><input type="checkbox" checked={settings.sitemap !== false} onChange={(e) => set('sitemap', e.target.checked)} /><span><b>Read the sitemap</b><span>Also checks the pages listed in the site's sitemap file. This finds pages that no other page links to.</span></span></label>
        <label className="check"><input type="checkbox" checked={settings.subdomains !== false} onChange={(e) => set('subdomains', e.target.checked)} /><span><b>Include sub-sites</b><span>Also checks addresses such as shop.your-business.com and blog.your-business.com when the scan finds links to them. With or without "www" always counts as the same site.</span></span></label>
        <div className="field">
          <span className="field-label" id="js-label"><b>Run the page's own scripts</b></span>
          <div className="seg" role="group" aria-labelledby="js-label">
            {([['off', 'Off'], ['layouts', 'A few pages per layout'], ['all', 'Every page']] as const).map(([v, l]) => (
              <button key={v} type="button" aria-pressed={(settings.runScripts ? (settings.scriptsEvery ? 'all' : 'layouts') : 'off') === v} onClick={() => onChange({ ...settings, runScripts: v !== 'off', scriptsEvery: v === 'all' })}>{l}</button>
            ))}
          </div>
          <span className="field-help">
            For sites that build their pages with JavaScript. A page that is empty without its scripts is checked with them on anyway. "A few pages per layout" runs them on 3 pages of each template (up to 300 pages): pages of one template run the same scripts. With scripts on, a page asks the site for much more (often hundreds of files), and the speed limit does not cover that, so "Every page" can make a site answer "too many requests". Scripts run in a locked-down sandbox, and the scan stops what they try to send: visitor counters, ad tracking and cart changes.
          </span>
        </div>
      </section>

      {isDesktop && <SignInPanel settings={settings} onChange={onChange} />}
    </div>
  );
}
