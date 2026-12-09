// "Pages behind a login": the person signs in to their website in a separate window of
// the app, and the scan then also checks the pages only signed-in visitors see.
// The password is typed into the website itself. The app never sees it or saves it.
import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { ScanSettings } from '../shared/types';
import { call, type SavedSignIn, type SignInOutcome } from '../desktop';
import { useScan } from '../scan/controller';

const RESULT: Record<SignInOutcome['result'], { tone: string; text: string }> = {
  proven: { tone: '', text: 'Saved. The scan will use this sign-in, and it can tell if the site ends it.' },
  unsure: {
    tone: ' warn',
    text: 'Saved, but the app cannot tell if you are signed in: the page you were on looks the same to everyone. To be sure, open the sign-in window again, go to a page only signed-in people see (such as My account), then press Done.',
  },
  failed: {
    tone: ' bad',
    text: 'Not saved. The scan could not get to that page, even with your sign-in. Open the sign-in window again, go to a plain signed-in page (such as My account), then press Done. A few sites keep the sign-in in a way the scan cannot use.',
  },
  elsewhere: {
    tone: ' bad',
    text: 'Not saved. The window was showing a different website than the one you asked for. Open the sign-in window again, sign in, stay on your own website, then press Done.',
  },
  nocookies: { tone: ' bad', text: 'Not saved. The site gave the window nothing to remember you by, so there is no sign-in to keep.' },
};

function when(at: number): string {
  return new Date(at * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function SignInPanel({ settings, onChange }: { settings: ScanSettings; onChange: (s: ScanSettings) => void }) {
  const scan = useScan();
  const [site, setSite] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SavedSignIn[]>([]);
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const [err, setErr] = useState('');

  const refresh = () => call<SavedSignIn[]>('signin_list').then(setSaved, () => {});
  const took = (o: SignInOutcome | null) => {
    setOpen(false);
    setOutcome(o);
    void refresh();
  };

  useEffect(() => {
    void refresh();
    // The window may still be open from before this screen was left.
    void call<boolean>('signin_shown').then(setOpen, () => {});
    // Closing the sign-in window with its X means the same as Done.
    const off = listen<SignInOutcome | null>('signin-closed', (e) => took(e.payload));
    return () => void off.then((f) => f());
  }, []);

  // A newly saved sign-in is meant to be used: turn the option on.
  useEffect(() => {
    if (outcome?.saved && !settings.signIn) onChange({ ...settings, signIn: true });
  }, [outcome]);

  const address = (site || scan.address).trim();
  const openWindow = async () => {
    setErr('');
    setOutcome(null);
    let u = address;
    if (!u) return setErr('Type the website address first, for example https://www.your-business.com');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try {
      new URL(u);
    } catch {
      return setErr('That does not look like a web address.');
    }
    setBusy(true);
    await call('signin_open', { url: u }).then(() => setOpen(true), (e) => setErr(String(e)));
    setBusy(false);
  };
  const done = async () => {
    setBusy(true);
    await call<SignInOutcome>('signin_done').then(took, (e) => {
      setOpen(false);
      setErr(String(e));
    });
    setBusy(false);
  };
  const cancel = async () => {
    await call('signin_cancel').catch(() => {});
    setOpen(false);
  };
  const forget = async () => {
    if (!confirm('Forget every saved sign-in? You can sign in again at any time.')) return;
    setBusy(true);
    setOutcome(null);
    await call('signin_forget').catch((e) => setErr(String(e)));
    await refresh();
    setBusy(false);
  };

  return (
    <section className="panel stack" aria-labelledby="o-signin">
      <h2 id="o-signin">Pages behind a login</h2>
      <p className="muted" style={{ margin: 0 }}>
        Some pages only show after you sign in, such as My account or a members' area. Sign in once, in a separate window, and the scan checks those pages too. You type your password into the website itself. This app never sees it and never saves it.
      </p>
      <label className="check">
        <input type="checkbox" checked={settings.signIn === true} onChange={(e) => onChange({ ...settings, signIn: e.target.checked })} />
        <span><b>Check pages behind a login</b><span>Uses the sign-in saved for the site being scanned. A site with no saved sign-in is scanned as a signed-out visitor.</span></span>
      </label>
      <div className="callout warn">
        <p><b>Use a plain visitor account, never an admin account.</b> The scan opens every link it finds. It leaves out links that look like Sign out, Delete or Cancel, but it cannot know every one. Parts of the signed-in pages, such as your name or an order, will show in the report.</p>
      </div>
      <div>
        <label className="field-label" htmlFor="signin-site">Website to sign in to</label>
        <div className="row">
          <input id="signin-site" className="grow" type="text" inputMode="url" value={site} onChange={(e) => setSite(e.target.value)} placeholder={scan.address || 'https://www.your-business.com'} disabled={open} />
          <button type="button" className="btn" onClick={openWindow} disabled={busy || open}>Open the sign-in window</button>
        </div>
        <span className="field-help">Leave it empty to use the address from the home screen. A few sites refuse "Sign in with Google" in a window like this; use the site's own password sign-in then.</span>
      </div>
      {open && (
        <div className="callout signin-steps" role="status">
          <p><b>The sign-in window is open.</b></p>
          <ol>
            <li>Sign in there, the way you always do.</li>
            <li>Go to a page only signed-in people see, such as My account.</li>
            <li>Come back here and press Done.</li>
          </ol>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={done} disabled={busy}>Done</button>
            <button type="button" className="btn btn-ghost" onClick={cancel} disabled={busy}>Cancel</button>
          </div>
        </div>
      )}
      <div role="alert">
        {err && <p className="callout bad">{err}</p>}
        {outcome && <p className={'callout' + RESULT[outcome.result].tone}>{RESULT[outcome.result].text}</p>}
      </div>
      {saved.length > 0 && (
        <div>
          <span className="field-label" id="signin-saved">Saved sign-ins</span>
          <ul className="signin-list" aria-labelledby="signin-saved">
            {saved.map((s) => (
              <li key={s.hosts.join(' ')}>
                <b>{s.hosts[0]}</b>
                <span className="muted"> saved {when(s.at)}. {s.proven ? 'The scan can tell if it ends.' : 'The scan cannot tell if it ends.'}</span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-sm" onClick={forget} disabled={busy || open}>Forget saved sign-ins</button>
          <span className="field-help">A sign-in lasts as long as the website keeps you signed in. When it ends, sign in here again.</span>
        </div>
      )}
    </section>
  );
}
