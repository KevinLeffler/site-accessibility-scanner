// Settings: hand a scan's results to an AI coding agent (see scan/agent.ts and agent.rs).
import { useEffect, useState } from 'react';
import { call, osName } from '../desktop';
import { Icon } from '../ui/common';
import type { AgentRule, AgentSettings } from '../scan/agent';
import { AGENT_REPORT_FILE } from '../scan/agent';
import { FIX_PLAN_FILE } from '../shared/markdown';

const EXAMPLE = `claude -p "Read ${FIX_PLAN_FILE} and follow it. Work on a new git branch. Do not publish."`;

export function AgentSetup() {
  const [rules, setRules] = useState<AgentRule[]>([]);
  const [appPath, setAppPath] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    call<AgentSettings>('agent_settings_load').then((s) => setRules(s.rules ?? [])).catch(() => {});
    call<{ appPath: string }>('agent_info').then((i) => setAppPath(i.appPath)).catch(() => {});
  }, []);
  const set = (i: number, next: Partial<AgentRule>) => {
    setMsg(null);
    setRules(rules.map((r, k) => (k === i ? { ...r, ...next } : r)));
  };
  const pick = async (i: number) => {
    const f = await call<string | null>('agent_pick_folder').catch(() => null);
    if (f) set(i, { folder: f });
  };
  const save = async () => {
    try {
      await call('agent_settings_save', { settings: { rules: rules.map((r) => ({ ...r, site: r.site.trim(), folder: r.folder.trim(), command: r.command.trim() })) } });
      setMsg({ ok: true, text: 'Saved.' });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  };
  const mcpLine = `claude mcp add site-scanner -- "${appPath || 'Site Accessibility Scanner'}" --mcp`;
  const copy = async () => {
    await navigator.clipboard.writeText(mcpLine).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <section className="panel stack" aria-labelledby="agent-h">
      <h2 id="agent-h"><Icon name="code" /> Hand the results to an AI coding agent (optional)</h2>
      <p className="muted" style={{ margin: 0 }}>
        After each scan of a site, the app can put the fix plan into a folder you pick, such as the folder with the site's code, and start a command there.
        The files are always named <b>{FIX_PLAN_FILE}</b> and <b>{AGENT_REPORT_FILE}</b>, so an agent knows where to look.
      </p>
      {rules.map((r, i) => (
        <fieldset key={i} className="stack agent-rule">
          <legend>{r.site.trim() || 'New site'}</legend>
          <label className="field" htmlFor={'ag-site-' + i}>
            <span className="field-label">Website</span>
            <input id={'ag-site-' + i} type="text" value={r.site} onChange={(e) => set(i, { site: e.target.value })} placeholder="www.your-business.com" />
          </label>
          <div className="field">
            <label className="field-label" htmlFor={'ag-folder-' + i}>Folder for the files</label>
            <div className="row">
              <input id={'ag-folder-' + i} className="grow" type="text" value={r.folder} onChange={(e) => set(i, { folder: e.target.value })} placeholder={osName === 'Windows' ? 'C:\\Sites\\my-site' : '/home/me/my-site'} />
              <button type="button" className="btn" onClick={() => pick(i)}>Pick a folder</button>
            </div>
          </div>
          <label className="field" htmlFor={'ag-cmd-' + i}>
            <span className="field-label">Command to start in that folder (leave empty for none)</span>
            <input id={'ag-cmd-' + i} type="text" value={r.command} onChange={(e) => set(i, { command: e.target.value })} placeholder={EXAMPLE} spellCheck={false} />
            <span className="faint">Runs after a scheduled scan of this site, without a window. Example: {EXAMPLE}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={r.manual} onChange={(e) => set(i, { manual: e.target.checked })} />
            <span>Also start the command after a scan I start myself</span>
          </label>
          <div className="row">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setMsg(null); setRules(rules.filter((_, k) => k !== i)); }}><Icon name="trash" /> Remove</button>
          </div>
        </fieldset>
      ))}
      {rules.some((r) => r.command.trim()) && (
        <div className="callout warn">
          <p>
            <b>A command that starts an agent uses your own AI plan or key, each time it runs.</b> Tell the agent to work on a copy (a branch or a staging copy) and not to publish. Look at its work before it goes live.
          </p>
        </div>
      )}
      {msg && <div className={'callout ' + (msg.ok ? '' : 'bad')} role="status"><p>{msg.text}</p></div>}
      <div className="row">
        <button type="button" className="btn" onClick={() => { setMsg(null); setRules([...rules, { site: '', folder: '', command: '', manual: false }]); }}><Icon name="folder" /> Add a site</button>
        <button type="button" className="btn btn-primary" onClick={save}>Save</button>
      </div>
      <details className="settings">
        <summary>Let an agent ask the app by itself (MCP)</summary>
        <div className="stack" style={{ padding: '4px 18px 14px' }}>
          <p style={{ margin: 0 }}>
            An agent that speaks MCP (Claude Code and others) can read your saved reports and have <b>one page checked again</b> after it fixed it, to see that the problem is gone. The app runs for the agent without a window.
          </p>
          <p style={{ margin: 0 }}>For Claude Code, run this once in the folder with your site's code:</p>
          <pre className="code-line">{mcpLine}</pre>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p className="faint" style={{ margin: 0 }}>
            Other agents: add a server that starts this app with <b>--mcp</b>. A check reads a web address, so the agent must give the address where its fix shows: a staging copy, or the site running on this computer.
          </p>
        </div>
      </details>
    </section>
  );
}
