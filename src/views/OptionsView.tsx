import { useScan } from '../scan/controller';
import { SettingsPanel } from './forms';

export function OptionsView() {
  const scan = useScan();
  return (
    <section className="page">
      <h1>Scan options</h1>
      <p className="muted">Saved automatically. They apply to the next scan.</p>
      <SettingsPanel settings={scan.settings} onChange={scan.setSettings} />
    </section>
  );
}
