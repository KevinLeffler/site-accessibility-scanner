// "Open in Claude Code": saves the fix plan in the site's project folder and opens Claude Code
// there with the prompt typed in. The person presses Enter. See src-tauri/src/claude_link.rs.
import { useEffect, useState } from 'react';
import type { Report } from '../shared/types';
import { siteName } from '../shared/report';
import { siteKey, type AgentSettings } from '../scan/agent';
import { call } from '../desktop';
import { Icon } from '../ui/common';

const PREFIX = 'sitescan.projectFolder.';
const AGENT = 'sitescan.claudeAgent.';
const TARGET = 'sitescan.claudeTarget';
type Target = 'desktop' | 'terminal';
interface ClaudeInfo {
  desktop: boolean;
  terminal: boolean;
  agents: { name: string; project: boolean }[];
}

export function OpenInClaude({ report, files, disabled }: { report: Report; files: () => { name: string; content: string }[]; disabled: boolean }) {
  const key = siteKey(siteName(report));
  const [folder, setFolder] = useState(() => localStorage.getItem(PREFIX + key) || '');
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<ClaudeInfo | null>(null);
  const [target, setTarget] = useState<Target | ''>(() => (localStorage.getItem(TARGET) as Target) || '');
  const [agent, setAgent] = useState(() => localStorage.getItem(AGENT + key) || '');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'setup' | 'bad'; text: string } | null>(null);

  // No folder picked here yet: use the one from the settings on the Scheduled scans page.
  useEffect(() => {
    if (folder) return;
    call<AgentSettings>('agent_settings_load')
      .then((s) => {
        const f = s.rules?.find((r) => key && siteKey(r.site) === key)?.folder;
        if (f) setFolder((now) => now || f);
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const look = (f: string) => call<ClaudeInfo>('claude_info', { folder: f });
  useEffect(() => {
    // The answer for an earlier folder must not replace the answer for this one.
    let old = false;
    look(folder).then((i) => { if (!old) setInfo(i); }).catch(() => {});
    return () => { old = true; };
  }, [folder]);

  // Not chosen yet: the desktop app when it is here, because it needs no setting up.
  const where: Target = target || (info && !info.desktop && info.terminal ? 'terminal' : 'desktop');
  const agents = info?.agents ?? [];
  const chosen = agents.some((a) => a.name === agent) ? agent : '';

  const choose = (t: Target) => {
    localStorage.setItem(TARGET, t);
    setTarget(t);
    setMsg(null);
  };
  const chooseAgent = (a: string) => {
    if (a) localStorage.setItem(AGENT + key, a);
    else localStorage.removeItem(AGENT + key);
    setAgent(a);
  };

  const pick = async () => {
    const f = await call<string | null>('agent_pick_folder').catch(() => null);
    if (!f) return '';
    localStorage.setItem(PREFIX + key, f);
    setFolder(f);
    setMsg(null);
    return f;
  };

  const open = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const f = folder || (await pick());
      if (!f) return;
      // Look again: the folder may be new, and an agent may have been added or removed.
      const now = await look(f);
      setInfo(now);
      const use = now.agents.some((a) => a.name === agent) ? agent : null;
      const out = await call<{ opened: boolean; folder: string }>('claude_open', { target: where, folder: f, agent: use, files: files() });
      setMsg(
        out.opened
          ? { kind: 'ok', text: where === 'desktop'
              ? 'The fix plan is in the folder. The Claude app opens and asks you to confirm the folder. Then the prompt is typed in. Read it, then press Enter to start.'
              : 'The fix plan is in the folder. Claude Code opens in a terminal window with the prompt typed in. Read it, then press Enter to start.' }
          : { kind: 'setup', text: out.folder },
      );
    } catch (e) {
      setMsg({ kind: 'bad', text: String((e as Error)?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="step-card claude-open">
      <span className="n" aria-hidden="true"><Icon name="code" size={18} /></span>
      <div className="stack">
        <div>
          <b>Do you use Claude Code? One button does all three steps</b>
          <p className="muted" style={{ margin: 0 }}>
            It saves the fix plan in your website's project folder and opens Claude Code there with the prompt typed in. Nothing starts until you press Enter.
          </p>
        </div>
        {folder && <p style={{ margin: 0, overflowWrap: 'anywhere' }}>Project folder: <b className="claude-folder">{folder}</b></p>}
        <fieldset className="claude-where">
          <legend className="field-label">Where should it open?</legend>
          <label className="check"><input type="radio" name="claude-where" checked={where === 'desktop'} onChange={() => choose('desktop')} /><span>Claude desktop app</span></label>
          <label className="check"><input type="radio" name="claude-where" checked={where === 'terminal'} onChange={() => choose('terminal')} /><span>Terminal</span></label>
        </fieldset>
        {agents.length > 0 ? (
          <label className="field" htmlFor="claude-agent">
            <span className="field-label">Agent to ask for</span>
            <select id="claude-agent" value={chosen} onChange={(e) => chooseAgent(e.target.value)}>
              <option value="">No special agent</option>
              {agents.map((a) => <option key={a.name} value={a.name}>{a.name} ({a.project ? 'from the project folder' : 'your own'})</option>)}
            </select>
          </label>
        ) : (
          folder && info && <p className="faint claude-no-agents" style={{ margin: 0 }}>No saved Claude agents were found in this folder or in your own Claude folder. That is fine: Claude does the work itself.</p>
        )}
        <div className="row">
          <button className="btn btn-primary" type="button" onClick={() => void open()} disabled={disabled || busy}>{folder ? 'Open in Claude Code' : 'Pick the folder and open in Claude Code'}</button>
          {folder && <button className="btn" type="button" onClick={() => void pick()} disabled={busy}>Change folder</button>}
        </div>
        <div role="status">
          {msg?.kind === 'ok' && <div className="callout"><p>{msg.text}</p></div>}
          {msg?.kind === 'bad' && <div className="callout bad"><p>{msg.text}</p></div>}
          {msg?.kind === 'setup' && where === 'desktop' && (
            <div className="callout warn">
              <p><b>The fix plan is saved, but the Claude app did not open.</b> It does not seem to be on this computer. Install it from claude.ai/download and open it once, or choose Terminal above.</p>
              <p>Do you use another agent? Open it in the project folder and paste the prompt from step 3 below.</p>
            </div>
          )}
          {msg?.kind === 'setup' && where === 'terminal' && (
            <div className="callout warn">
              <p><b>The fix plan is saved, but Claude Code did not open.</b> Its links are not turned on on this computer yet. You do this once:</p>
              <ol style={{ margin: '6px 0', paddingLeft: 22 }}>
                <li>Open a terminal, type <b>claude</b> and press Enter.</li>
                <li>The first time, it asks a few questions: colours, how to sign in, and if you trust the folder. Answer them.</li>
                <li>Send it any message, for example <b>/help</b>.</li>
                <li>Close it, come back here and press the button again.</li>
              </ol>
              <p>Do you use another agent? Open it in the project folder and paste the prompt from step 3 below.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
