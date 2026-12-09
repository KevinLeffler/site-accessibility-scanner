import { useState } from 'react';
import { useScan } from '../scan/controller';
import { siteKey, sitesWithWords } from '../scan/sitewords';
import { SettingsPanel } from './forms';
import { SiteDictionary } from './ReportParts';

export function OptionsView() {
  const scan = useScan();
  return (
    <section className="page">
      <h1>Scan options</h1>
      <p className="muted">Saved automatically. They apply to the next scan.</p>
      <SettingsPanel settings={scan.settings} onChange={scan.setSettings} />
      <SpellingPanel address={scan.address} />
    </section>
  );
}

/** Words that are spelled right for one website (shop names, trade words). */
function SpellingPanel({ address }: { address: string }) {
  const fromBar = siteKey(/^https?:/i.test(address) ? address : 'https://' + address);
  const known = sitesWithWords();
  const [typed, setTyped] = useState('');
  const site = siteKey(typed ? (/^https?:/i.test(typed) ? typed : 'https://' + typed) : '') || fromBar || known[0] || '';
  return (
    <section className="panel stack options" aria-labelledby="o-spell" style={{ marginTop: 18 }}>
      <h2 id="o-spell">Spelling: words that are right</h2>
      <p className="muted" style={{ margin: 0 }}>
        Names, brands and trade words the spell check does not know. Add them here and they are never flagged on that website again. Each website has its own list.
      </p>
      <div>
        <label className="field-label" htmlFor="spell-site">Website</label>
        <input id="spell-site" list="spell-sites" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={site || 'www.your-business.com'} />
        <datalist id="spell-sites">{known.map((k) => <option key={k} value={k} />)}</datalist>
        <span className="field-help">{site ? <>Showing the list for <b>{site}</b>. Type another address to switch.</> : 'Type the website address first.'}</span>
      </div>
      {site && <SiteDictionary key={site} site={site} open />}
    </section>
  );
}
