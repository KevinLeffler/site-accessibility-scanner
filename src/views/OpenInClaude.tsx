// "Open in Claude Code": saves the fix plan in the site's project folder and opens Claude Code
// there with the prompt typed in. The person presses Enter. See src-tauri/src/claude_link.rs.
import { useEffect, useState } from 'react';
import type { Report } from '../shared/types';
import { siteName } from '../shared/report';
import { siteKey, type AgentSettings } from '../scan/agent';
import { call } from '../desktop';
import { Icon } from '../ui/common';

const PREFIX = 'sitescan.projectFolder.';

export function OpenInClaude({ report, files, disabled }: { report: Report; files: () => { name: string; content: string }[]; disabled: boolean }) {
  const key = siteKey(siteName(report));
  const [folder, setFolder] = useState(() => localStorage.getItem(PREFIX + key) || '');
  const [busy, setBusy] = useState(false);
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
      const out = await call<{ opened: boolean; folder: string }>('claude_open', { folder: f, files: files() });
      setMsg(
        out.opened
          ? { kind: 'ok', text: 'The fix plan is in the folder. Claude Code opens in a terminal window with the prompt typed in. Read it, then press Enter to start.' }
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
        <div className="row">
          <button className="btn btn-primary" type="button" onClick={() => void open()} disabled={disabled || busy}>{folder ? 'Open in Claude Code' : 'Pick the folder and open in Claude Code'}</button>
          {folder && <button className="btn" type="button" onClick={() => void pick()} disabled={busy}>Change folder</button>}
        </div>
        <div role="status">
          {msg?.kind === 'ok' && <div className="callout"><p>{msg.text}</p></div>}
          {msg?.kind === 'bad' && <div className="callout bad"><p>{msg.text}</p></div>}
          {msg?.kind === 'setup' && (
            <div className="callout warn">
              <p><b>The fix plan is saved, but Claude Code did not open.</b> Its links are not turned on on this computer yet. You do this once:</p>
              <ol style={{ margin: '6px 0', paddingLeft: 22 }}>
                <li>Open a terminal, type <b>claude</b> and press Enter.</li>
                <li>Send it any message, for example <b>/help</b>.</li>
                <li>Close it, come back here and press the button again.</li>
              </ol>
              <p>Do you use another agent, or Claude Code in a desktop app? Open it in the project folder and paste the prompt from step 3 below.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
