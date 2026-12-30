import { useEffect, useMemo, useRef, useState } from 'react';
import type { Category, Report, Severity } from '../shared/types';
import { CATEGORY_INFO, SEVERITY_INFO } from '../shared/types';
import { agentPrompt, FIX_PLAN_FILE, FULL_LIST_FILE, planCut, toFullList, toMarkdown } from '../shared/markdown';
import { isDesktop } from '../desktop';
import { OpenInClaude } from './OpenInClaude';
import { CopyButton, Icon, saveFile, saveFiles, useToast } from '../ui/common';

export function FixDialog({ report, onClose }: { report: Report; onClose: () => void }) {
  const [cats, setCats] = useState<Category[]>(report.settings.categories);
  const [minSev, setMinSev] = useState<Severity>('minor');
  const [review, setReview] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const toast = useToast();
  const opts = { categories: cats, minSeverity: minSev, includeReview: review };
  // Problems with more places than the plan can show. Then the plan alone is not
  // enough and the agent needs the full list file too.
  const cut = useMemo(() => planCut(report, opts), [report, cats, minSev, review]); // eslint-disable-line react-hooks/exhaustive-deps
  const md = () => toMarkdown(report, { ...opts, fullList: cut > 0 });

  async function savePackage() {
    try {
      const where = await saveFiles([
        { name: FIX_PLAN_FILE, content: md(), type: 'text/markdown' },
        { name: FULL_LIST_FILE, content: toFullList(report, opts), type: 'application/json' },
      ]);
      if (where) toast(`Saved 2 files in ${where}`);
    } catch (e) {
      toast('Could not save the files: ' + String(e));
    }
  }

  useEffect(() => {
    box.current?.querySelector<HTMLElement>('h2')?.focus();
    const prev = opener.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && box.current) {
        const f = [...box.current.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]')].filter((x) => !x.hasAttribute('disabled'));
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      (prev as HTMLElement | null)?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="fix-h" ref={box}>
        <div className="modal-head">
          <div className="grow">
            <h2 id="fix-h" tabIndex={-1} style={{ outline: 'none' }}><Icon name="sparkle" /> Fix it with an AI coding agent</h2>
            <p className="muted" style={{ margin: 0 }}>Works with Claude Code, Cursor, GitHub Copilot, Codex, Aider and others. Three steps.</p>
          </div>
          <button className="btn btn-ghost btn-sm" type="button" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>

        {isDesktop && (
          <OpenInClaude
            report={report}
            disabled={!cats.length}
            files={() => [{ name: FIX_PLAN_FILE, content: md() }, ...(cut > 0 ? [{ name: FULL_LIST_FILE, content: toFullList(report, opts) }] : [])]}
          />
        )}

        <div className="step-card">
          <span className="n">1</span>
          <div className="stack">
            <div>
              <b>{cut > 0 ? 'Save the fix package' : 'Download the fix plan'}</b>
              <p className="muted" style={{ margin: 0 }}>A plain-text list of every problem, where it is, and how to fix it, written for a coding agent.</p>
            </div>
            <details className="settings">
              <summary>What to include</summary>
              <div className="settings-body">
                <div>
                  {report.settings.categories.map((c) => (
                    <label className="check" key={c} style={{ padding: '4px 0' }}>
                      <input type="checkbox" checked={cats.includes(c)} onChange={(e) => setCats(e.target.checked ? [...cats, c] : cats.filter((x) => x !== c))} />
                      <span><b>{CATEGORY_INFO[c].label}</b></span>
                    </label>
                  ))}
                </div>
                <div className="stack">
                  <label className="field" htmlFor="minsev">
                    <span className="field-label">Lowest priority to include</span>
                    <select id="minsev" value={minSev} onChange={(e) => setMinSev(e.target.value as Severity)}>
                      {(['critical', 'serious', 'moderate', 'minor'] as Severity[]).map((s) => <option key={s} value={s}>{SEVERITY_INFO[s].label}{s === 'minor' ? ' (everything)' : ''}</option>)}
                    </select>
                  </label>
                  <label className="check"><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /><span><b>Include "needs manual review"</b></span></label>
                </div>
              </div>
            </details>
            {cut > 0 ? (
              <>
                <div className="callout plan-big">
                  <p><b>This plan is too big to copy.</b> {cut} problem{cut === 1 ? ' has' : 's have'} more places than the plan can show. Save the fix package instead: the plan, plus a second file that lists every place. Your coding agent needs both.</p>
                </div>
                <div className="row">
                  <button className="btn btn-primary" type="button" onClick={() => void savePackage()} disabled={!cats.length}><Icon name="download" /> Save fix package (2 files)</button>
                </div>
              </>
            ) : (
              <>
                <p className="muted plan-complete" style={{ margin: 0 }}>This plan is complete: it has every place the scan found.</p>
                <div className="row">
                  <button className="btn btn-primary" type="button" onClick={() => void saveFile(FIX_PLAN_FILE, md(), 'text/markdown')} disabled={!cats.length}><Icon name="download" /> Download {FIX_PLAN_FILE}</button>
                  <CopyButton text={md} label="Or copy the whole plan" done="Fix plan copied" className="btn" />
                </div>
              </>
            )}
          </div>
        </div>

        <div className="step-card">
          <span className="n">2</span>
          <div>
            {cut > 0 ? (
              <>
                <b>Put both files in your website's project folder</b>
                <p className="muted" style={{ margin: 0 }}>The folder your coding agent works in, next to your site's code. Save them straight there in step 1. The agent reads the second file in parts, so it must work in that folder, not only in a chat.</p>
              </>
            ) : (
              <>
                <b>Put the file in your website's project folder</b>
                <p className="muted" style={{ margin: 0 }}>The folder your coding agent works in, next to your site's code. No project folder? Paste the copied plan straight into the agent's chat instead.</p>
              </>
            )}
          </div>
        </div>

        <div className="step-card">
          <span className="n">3</span>
          <div className="stack">
            <div>
              <b>Paste this into your coding agent</b>
            </div>
            <div className="prompt-box" tabIndex={0} aria-label="Prompt for the coding agent">{agentPrompt(report, cut > 0)}</div>
            <div className="row">
              <CopyButton text={() => agentPrompt(report, cut > 0)} label="Copy prompt" done="Prompt copied" className="btn btn-primary" />
            </div>
          </div>
        </div>

        <div className="callout" style={{ marginTop: 6 }}>
          <p><b>Then scan again</b> to confirm the fixes, and test by hand with only a keyboard (Tab, Enter, Esc). Review what the agent changed before you publish it.</p>
        </div>
      </div>
    </div>
  );
}
