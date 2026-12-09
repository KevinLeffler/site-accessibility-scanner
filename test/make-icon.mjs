// Renders the app icon (rounded corners baked in, transparent outside) to src-tauri/icons/source.png
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
await p.setContent(`<html><body style="margin:0;background:transparent">
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2dd4bf"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs><rect width="64" height="64" rx="13.44" fill="url(#g)"/><circle cx="28" cy="28" r="13" fill="none" stroke="#062823" stroke-width="6"/><path d="M37.5 37.5 49 49" stroke="#062823" stroke-width="7" stroke-linecap="round"/><path d="m22 28.5 4.5 4.5 8-9" fill="none" stroke="#062823" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg></body></html>`);
await p.screenshot({ path: 'src-tauri/icons/source.png', omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
await b.close();
