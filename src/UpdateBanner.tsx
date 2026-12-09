// Tells the user when a newer version of the app is out and installs it with one click.
// The app checks GitHub once at start. Updates are signed, and the app refuses one
// whose signature does not match the key built into it.
import { useEffect, useState } from 'react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { Icon } from './ui/common';
import { useScan } from './scan/controller';
import { releasesUrl } from './desktop';

const SKIP_KEY = 'sitescan.skipUpdate';

export function useUpdate(enabled: boolean) {
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let gone = false;
    // Wait a moment so a scheduled run can say it is one before we offer anything.
    const t = setTimeout(() => {
      check().then((u) => {
        if (!gone && u && localStorage.getItem(SKIP_KEY) !== u.version) setUpdate(u);
      }, () => { /* offline or GitHub down: try again next start */ });
    }, 4000);
    return () => { gone = true; clearTimeout(t); };
  }, [enabled]);
  return [update, setUpdate] as const;
}

export function UpdateBanner({ update, onClose }: { update: Update; onClose: () => void }) {
  const scan = useScan();
  const [state, setState] = useState<'ready' | 'busy' | 'failed'>('ready');
  const [pct, setPct] = useState<number | null>(null);
  if (scan.scheduled) return null;

  async function install() {
    setState('busy');
    let total = 0;
    let got = 0;
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === 'Started') total = e.data.contentLength ?? 0;
        else if (e.event === 'Progress') {
          got += e.data.chunkLength;
          if (total) setPct(Math.min(100, Math.round((got / total) * 100)));
        }
      });
      await relaunch();
    } catch {
      setState('failed');
    }
  }

  return (
    <div className="update-banner" role="status">
      <Icon name="download" />
      <span className="grow">
        {state === 'failed' ? (
          <><b>The update did not install.</b> Check your internet and try again, or get it from the download page.</>
        ) : state === 'busy' ? (
          <><b>Getting version {update.version}...</b> {pct !== null ? `${pct}%` : ''} The app restarts by itself when it is done.</>
        ) : (
          <><b>Version {update.version} is out.</b> You have {update.currentVersion}.{' '}
            {scan.running ? 'You can update when this scan is done.' : 'Updating takes about a minute and restarts the app. Your reports are kept.'}</>
        )}
      </span>
      {state !== 'busy' && (
        <>
          <a className="btn btn-ghost btn-sm" href={`${releasesUrl}/tag/v${update.version}`} target="_blank" rel="noreferrer">What's new</a>
          <button type="button" className="btn btn-primary btn-sm" onClick={install} disabled={scan.running}>
            {state === 'failed' ? 'Try again' : 'Update now'}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { localStorage.setItem(SKIP_KEY, update.version); onClose(); }}>
            Skip this version
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Later</button>
        </>
      )}
    </div>
  );
}
