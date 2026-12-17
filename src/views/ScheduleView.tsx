import { useEffect, useState, type ReactNode } from 'react';
import { call, isDesktop, osName, type EmailSettings } from '../desktop';
import { SCOPE_LABEL, type Scope } from '../scan/crawler';
import { useScan } from '../scan/controller';
import { Icon, useToast } from '../ui/common';
import { PageLimitField } from './forms';
import { AgentSetup } from './AgentSetup';
import { speedText, standardText } from '../shared/types';

interface Row {
  name: string;
  nextRun: string;
  lastRun: string;
  status: string;
  command: string;
  schedule: string;
}

const DAYS: [string, string][] = [['MON', 'Monday'], ['TUE', 'Tuesday'], ['WED', 'Wednesday'], ['THU', 'Thursday'], ['FRI', 'Friday'], ['SAT', 'Saturday'], ['SUN', 'Sunday']];

const PROVIDERS: Record<string, { label: string; host: string; port: number; steps: ReactNode[] }> = {
  gmail: {
    label: 'Gmail or Google Workspace',
    host: 'smtp.gmail.com',
    port: 587,
    steps: [
      <>Open <b>myaccount.google.com</b> in your web browser and sign in.</>,
      <>Click <b>Security</b> on the left. Find <b>2-Step Verification</b> and turn it on if it is off. (Google needs this before it gives app passwords.)</>,
      <>Go to <b>myaccount.google.com/apppasswords</b>.</>,
      <>Type a name such as <b>Site scanner</b> and click <b>Create</b>.</>,
      <>Google shows a password made of 16 letters. Copy it. This is not your normal password; it only lets this app send email.</>,
      <>Back here: type your Gmail address in <b>Your email address</b>, paste the 16 letters into <b>App password</b>, type who should get the report, press <b>Save</b>, then <b>Send a test email</b>.</>,
    ],
  },
  m365: {
    label: 'Microsoft 365 (work email)',
    host: 'smtp.office365.com',
    port: 587,
    steps: [
      <>Microsoft 365 blocks apps from sending email until it is allowed. Ask the person who runs your Microsoft 365 (your admin) to do step 2. If that is you, do it yourself.</>,
      <>Go to <b>admin.microsoft.com</b>, click <b>Users</b>, then <b>Active users</b>, click your name, open the <b>Mail</b> tab, click <b>Manage email apps</b>, tick <b>Authenticated SMTP</b> and click <b>Save</b>.</>,
      <>If you sign in with a code on your phone, make an app password: go to <b>mysignins.microsoft.com/security-info</b>, click <b>Add sign-in method</b>, pick <b>App password</b> and copy it. If you do not use phone codes, use your normal password.</>,
      <>Back here: type your work email address and the password, type who should get the report, press <b>Save</b>, then <b>Send a test email</b>.</>,
      <>If the test fails with an "authentication" message, your company has turned this off for everyone. Use a Gmail account for the reports instead.</>,
    ],
  },
  outlook: {
    label: 'Outlook.com or Hotmail (personal)',
    host: 'smtp-mail.outlook.com',
    port: 587,
    steps: [
      <>Microsoft is switching off app sending for many personal Outlook.com and Hotmail accounts. It may not work; Gmail is the easiest choice.</>,
      <>To try: go to <b>account.microsoft.com/security</b>, turn on <b>two-step verification</b>, then under <b>App passwords</b> click <b>Create a new app password</b> and copy it.</>,
      <>Back here: type your Outlook address and the app password, press <b>Save</b>, then <b>Send a test email</b>.</>,
    ],
  },
  yahoo: {
    label: 'Yahoo Mail',
    host: 'smtp.mail.yahoo.com',
    port: 465,
    steps: [
      <>Sign in at <b>login.yahoo.com</b>, open <b>Account info</b>, then <b>Account security</b>.</>,
      <>Click <b>Generate app password</b> (or <b>Manage app passwords</b>), type <b>Site scanner</b>, click <b>Generate</b> and copy the password.</>,
      <>Back here: type your Yahoo address and the app password, press <b>Save</b>, then <b>Send a test email</b>.</>,
    ],
  },
  icloud: {
    label: 'iCloud Mail',
    host: 'smtp.mail.me.com',
    port: 587,
    steps: [
      <>Go to <b>account.apple.com</b> and sign in. Open <b>Sign-In and Security</b>, then <b>App-Specific Passwords</b>.</>,
      <>Click the <b>+</b>, type <b>Site scanner</b>, and copy the password Apple shows.</>,
      <>Back here: type your full iCloud address (ending in @icloud.com) and the app password, press <b>Save</b>, then <b>Send a test email</b>.</>,
    ],
  },
  other: {
    label: 'Another email provider',
    host: '',
    port: 587,
    steps: [
      <>Search the web for "<b>your provider name SMTP settings</b>" or ask your email or web host. You need the <b>server name</b> (looks like smtp.something.com) and the <b>port</b> (usually 587, sometimes 465).</>,
      <>Many providers want an <b>app password</b> instead of your normal one. Their help page will say how to make one.</>,
      <>Type the server, port, your address and password here, press <b>Save</b>, then <b>Send a test email</b>.</>,
    ],
  },
};

const CHAT_GUIDES: Record<string, { label: string; steps: ReactNode[] }> = {
  slack: {
    label: 'Slack',
    steps: [
      <>Open <b>api.slack.com/apps</b> in your browser (sign in to Slack if asked) and click <b>Create New App</b>, then <b>From scratch</b>.</>,
      <>Name it <b>Site scanner</b>, pick your workspace, and click <b>Create App</b>.</>,
      <>On the left click <b>Incoming Webhooks</b> and switch it <b>On</b>.</>,
      <>Scroll down, click <b>Add New Webhook to Workspace</b>, pick the channel for the reports, and click <b>Allow</b>.</>,
      <>Click <b>Copy</b> next to the new address (it starts with https://hooks.slack.com/). Paste it below, press <b>Save</b>, then <b>Send a test message</b>.</>,
    ],
  },
  teams: {
    label: 'Microsoft Teams',
    steps: [
      <>In Teams, go to the channel for the reports. Click the <b>...</b> next to the channel name and choose <b>Workflows</b>.</>,
      <>Pick <b>Post to a channel when a webhook request is received</b>.</>,
      <>Give it a name such as <b>Site scanner</b>, click <b>Next</b>, check the team and channel, and click <b>Add workflow</b>.</>,
      <>Teams shows a long web address. Click the copy button, paste it below, press <b>Save</b>, then <b>Send a test message</b>.</>,
    ],
  },
  discord: {
    label: 'Discord',
    steps: [
      <>In Discord, open your server, click the server name at the top, then <b>Server Settings</b>.</>,
      <>Click <b>Integrations</b>, then <b>Webhooks</b>, then <b>New Webhook</b>.</>,
      <>Pick the channel, then click <b>Copy Webhook URL</b>. Paste it below, press <b>Save</b>, then <b>Send a test message</b>.</>,
    ],
  },
};

function Steps({ items }: { items: ReactNode[] }) {
  return <ol className="steps">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>;
}

function guessProvider(host: string): string {
  return Object.entries(PROVIDERS).find(([, p]) => p.host && p.host === host)?.[0] ?? (host ? 'other' : 'gmail');
}

export function ScheduleView() {
  if (!isDesktop)
    return (
      <section className="page">
        <h1>Scheduled scans</h1>
        <div className="callout warn"><p>Scheduled scans, email and chat reports need the desktop app. This is the browser preview.</p></div>
      </section>
    );
  return (
    <section className="page">
      <h1>Scheduled scans</h1>
      <p className="muted" style={{ maxWidth: '75ch' }}>
        Check your site on a timer and get the report by email or chat. {osName === 'Windows' ? 'Windows Task Scheduler' : osName === 'Mac' ? 'Your Mac' : 'cron'} starts the scan for you at the time you pick. Your computer must be on and you must be signed in at that time. {osName === 'Mac' ? 'If the Mac is asleep, the scan starts when it wakes.' : 'If the computer is off, that scan is skipped and the next one runs as normal.'}
      </p>
      <Schedules />
      <div className="grid-2" style={{ alignItems: 'start', marginTop: 18 }}>
        <EmailSetup />
        <ChatSetup />
      </div>
      <div style={{ marginTop: 18 }}>
        <AgentSetup />
      </div>
    </section>
  );
}

function Schedules() {
  const scan = useScan();
  const toast = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState('');
  const [url, setUrl] = useState(scan.address);
  const [scope, setScope] = useState<Scope>('site');
  const [freq, setFreq] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [day, setDay] = useState('MON');
  const [date, setDate] = useState(1);
  const [time, setTime] = useState('02:00');
  const [pages, setPages] = useState(scan.settings.maxPages);
  const [level, setLevel] = useState(scan.settings.wcagLevel);
  const [email, setEmail] = useState(true);
  const refresh = () => call<Row[]>('schedule_list').then(setRows).catch((e) => setErr(String(e)));
  useEffect(() => {
    void refresh();
  }, []);
  const create = async () => {
    setErr('');
    let u = url.trim();
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try {
      new URL(u);
    } catch {
      return setErr('Type the website address first.');
    }
    try {
      const name = new URL(u).host + ' ' + freq;
      await call('schedule_create', { s: { name, freq, day, date, time, url: u, pages, level, scope, email } });
      toast('Scheduled');
      await refresh();
    } catch (e) {
      setErr(String(e));
    }
  };
  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <section className="panel stack" aria-labelledby="new-h">
        <h2 id="new-h">Add a scheduled scan</h2>
        <label className="field" htmlFor="s-url">
          <span className="field-label">Website address</span>
          <input id="s-url" type="text" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.your-business.com" />
        </label>
        <label className="field" htmlFor="s-scope">
          <span className="field-label">What to check</span>
          <select id="s-scope" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            {(Object.keys(SCOPE_LABEL) as Scope[]).map((k) => <option key={k} value={k}>{SCOPE_LABEL[k]}</option>)}
          </select>
        </label>
        <div className="row">
          <div>
            <span className="field-label" id="freq-l">How often</span>
            <div className="seg" role="group" aria-labelledby="freq-l">
              {(['daily', 'weekly', 'monthly'] as const).map((f) => (
                <button key={f} type="button" aria-pressed={freq === f} onClick={() => setFreq(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
              ))}
            </div>
          </div>
          {freq === 'weekly' && (
            <label className="field" htmlFor="s-day" style={{ minWidth: 150 }}>
              <span className="field-label">Day</span>
              <select id="s-day" value={day} onChange={(e) => setDay(e.target.value)}>{DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
          )}
          {freq === 'monthly' && (
            <label className="field" htmlFor="s-date" style={{ width: 130 }}>
              <span className="field-label">Day of month</span>
              <input id="s-date" type="number" min={1} max={28} value={date} onChange={(e) => setDate(Math.max(1, Math.min(28, Number(e.target.value) || 1)))} />
            </label>
          )}
          <label className="field" htmlFor="s-time" style={{ width: 140 }}>
            <span className="field-label">Time</span>
            <input id="s-time" type="time" value={time} onChange={(e) => setTime(e.target.value || '02:00')} />
          </label>
        </div>
        <div className="row">
          <PageLimitField id="s-pages" value={pages} onChange={setPages} />
          <label className="field" htmlFor="s-level" style={{ width: 140 }}>
            <span className="field-label">WCAG level</span>
            <select id="s-level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)}><option>A</option><option>AA</option><option>AAA</option></select>
          </label>
        </div>
        <p className="faint" style={{ margin: 0 }}>Uses your Scan options for the rulebook ({standardText(scan.settings)}), areas to check and speed limit ({speedText(scan.settings.speed)}).</p>
        <label className="check"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /><span><b>Email the report when it is done</b><span>Uses the email settings below. Chat messages are sent too if you set them up.</span></span></label>
        <p className="faint" style={{ margin: 0 }}>Tip: big sites take hours, so pick a time at night. The computer stays awake until the scan ends, then the app closes by itself.</p>
        <div role="alert" style={{ color: 'var(--critical)' }}>{err}</div>
        <div><button type="button" className="btn btn-primary" onClick={create}><Icon name="clock" /> Add schedule</button></div>
      </section>
      <section className="panel stack" aria-labelledby="list-h">
        <div className="row">
          <h2 id="list-h" className="grow" style={{ margin: 0 }}>Your schedules</h2>
          <button type="button" className="btn btn-sm" onClick={() => call('open_folder', { sub: 'scheduled' })}><Icon name="folderOpen" /> Scheduled reports folder</button>
        </div>
        {rows.length === 0 ? (
          <p className="muted">None yet. Add one on the left.</p>
        ) : (
          rows.map((r) => (
            <div className="report-item" key={r.name} style={{ gridTemplateColumns: '1fr auto' }}>
              <div style={{ minWidth: 0 }}>
                <b>{r.name}</b>
                <div className="muted" style={{ fontSize: '0.86rem' }}>{r.schedule}{r.nextRun ? ` | next: ${r.nextRun}` : ''}{r.lastRun && !/^N\/A|1999/.test(r.lastRun) ? ` | last: ${r.lastRun}` : ''}</div>
              </div>
              <div className="row actions">
                <button type="button" className="btn btn-sm" onClick={() => call('schedule_run_now', { name: r.name }).then(() => toast('Started')).catch((e) => setErr(String(e)))}>Run now</button>
                <button type="button" className="btn btn-sm btn-ghost btn-danger" aria-label={`Delete schedule ${r.name}`} onClick={() => confirm('Delete this schedule?') && call('schedule_delete', { name: r.name }).then(refresh).catch((e) => setErr(String(e)))}>
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          ))
        )}
        <p className="faint" style={{ margin: 0 }}>Scheduled reports also appear under Reports, with what changed since the last scan.</p>
      </section>
    </div>
  );
}

function useNotifySettings() {
  const [s, setS] = useState<EmailSettings>({ host: '', port: 587, user: '', pass: '', from: '', to: '', webhook: '' });
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    call<EmailSettings>('email_settings_load').then((x) => { setS({ ...x, webhook: x.webhook ?? '' }); setLoaded(true); }).catch(() => setLoaded(true));
  }, []);
  /** Saves only the fields given, so the email and chat boxes never overwrite each other. */
  const save = async (next: Partial<EmailSettings>) => {
    const fresh = await call<EmailSettings>('email_settings_load').catch(() => s);
    const merged = { ...fresh, ...next };
    await call('email_settings_save', { settings: merged });
    setS(merged);
    return merged;
  };
  return { s, setS, save, loaded };
}

function EmailSetup() {
  const { s, setS, save, loaded } = useNotifySettings();
  const [provider, setProvider] = useState('gmail');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (loaded) setProvider(guessProvider(s.host));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  const pick = (k: string) => {
    setProvider(k);
    const p = PROVIDERS[k];
    if (p.host) setS({ ...s, host: p.host, port: p.port });
  };
  const set = <K extends keyof EmailSettings>(k: K, v: EmailSettings[K]) => setS({ ...s, [k]: v });
  const emailPart = () => ({ host: s.host, port: s.port, user: s.user, pass: s.pass, from: s.from || s.user, to: s.to });
  const doSave = async () => {
    await save(emailPart());
    setMsg({ ok: true, text: 'Saved.' });
  };
  const test = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const saved = await save(emailPart());
      await call('email_send', {
        settings: saved,
        subject: 'Test from Site Accessibility Scanner',
        html: '<p>It works. Scheduled scan reports will arrive at this address.</p>',
        text: 'It works. Scheduled scan reports will arrive at this address.',
        files: [],
      });
      setMsg({ ok: true, text: `Test email sent to ${saved.to}. Check the inbox (and the spam folder).` });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel stack" aria-labelledby="email-h">
      <h2 id="email-h"><Icon name="mail" /> Email the reports</h2>
      <label className="field" htmlFor="e-prov">
        <span className="field-label">Which email do you use?</span>
        <select id="e-prov" value={provider} onChange={(e) => pick(e.target.value)}>
          {Object.entries(PROVIDERS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
        </select>
      </label>
      <details className="settings" open={!s.user}>
        <summary>Step by step: set up {PROVIDERS[provider].label}</summary>
        <div style={{ padding: '4px 18px 14px' }}><Steps items={PROVIDERS[provider].steps} /></div>
      </details>
      {provider === 'other' && (
        <div className="row">
          <label className="field grow" htmlFor="e-host"><span className="field-label">Mail server</span><input id="e-host" type="text" value={s.host} onChange={(e) => set('host', e.target.value.trim())} placeholder="smtp.example.com" /></label>
          <label className="field" htmlFor="e-port" style={{ width: 110 }}><span className="field-label">Port</span><input id="e-port" type="number" value={s.port} onChange={(e) => set('port', Number(e.target.value) || 587)} /></label>
        </div>
      )}
      <label className="field" htmlFor="e-user">
        <span className="field-label">Your email address</span>
        <input id="e-user" type="email" autoComplete="email" value={s.user} onChange={(e) => set('user', e.target.value.trim())} placeholder="you@gmail.com" />
      </label>
      <label className="field" htmlFor="e-pass">
        <span className="field-label">App password</span>
        <input id="e-pass" type="password" autoComplete="new-password" value={s.pass} onChange={(e) => set('pass', e.target.value)} placeholder="the password from the steps above" />
        <span className="field-help">Kept only on this computer, in the app's own settings file.</span>
      </label>
      <label className="field" htmlFor="e-to">
        <span className="field-label">Send reports to</span>
        <input id="e-to" type="text" value={s.to} onChange={(e) => set('to', e.target.value)} placeholder="you@your-business.com, web-person@example.com" />
        <span className="field-help">One or more addresses, separated by commas.</span>
      </label>
      {msg && <div className={'callout ' + (msg.ok ? '' : 'bad')} role="status"><p>{msg.text}</p></div>}
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={doSave}>Save</button>
        <button type="button" className="btn" onClick={test} disabled={busy || !s.user || !s.to || !s.host}><Icon name="mail" /> {busy ? 'Sending...' : 'Send a test email'}</button>
      </div>
    </section>
  );
}

function ChatSetup() {
  const { s, setS, save } = useNotifySettings();
  const [which, setWhich] = useState('slack');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const test = async () => {
    setMsg(null);
    try {
      await save({ webhook: s.webhook });
      await call('webhook_send', { url: s.webhook, text: 'Site Accessibility Scanner test: scheduled scan reports will be posted here.' });
      setMsg({ ok: true, text: 'Test message sent. Look in your channel.' });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  };
  return (
    <section className="panel stack" aria-labelledby="chat-h">
      <h2 id="chat-h"><Icon name="list" /> Post a message to chat (optional)</h2>
      <p className="muted" style={{ margin: 0 }}>A short note with the score and top problems, posted when a scheduled scan ends.</p>
      <div className="seg" role="group" aria-label="Chat app">
        {Object.entries(CHAT_GUIDES).map(([k, g]) => <button key={k} type="button" aria-pressed={which === k} onClick={() => setWhich(k)}>{g.label}</button>)}
      </div>
      <details className="settings" open={!s.webhook}>
        <summary>Step by step: set up {CHAT_GUIDES[which].label}</summary>
        <div style={{ padding: '4px 18px 14px' }}><Steps items={CHAT_GUIDES[which].steps} /></div>
      </details>
      <label className="field" htmlFor="c-hook">
        <span className="field-label">Chat address (webhook)</span>
        <input id="c-hook" type="url" value={s.webhook} onChange={(e) => setS({ ...s, webhook: e.target.value.trim() })} placeholder="https://hooks.slack.com/services/..." />
      </label>
      {msg && <div className={'callout ' + (msg.ok ? '' : 'bad')} role="status"><p>{msg.text}</p></div>}
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={async () => { await save({ webhook: s.webhook }); setMsg({ ok: true, text: 'Saved.' }); }}>Save</button>
        <button type="button" className="btn" onClick={test} disabled={!s.webhook}>Send a test message</button>
      </div>
    </section>
  );
}
