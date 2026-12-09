// Privacy checks on the cookies a website's server sets when a page is first loaded.
// The desktop app reads the Set-Cookie headers (names and settings only, never values).
// Cookies made later by scripts in the browser are not seen here.

import type { Issue, IssueNode } from '../shared/types';
import { ruleIssue } from '../shared/report';

// Well-known analytics and advertising cookie names.
const TRACKING: [RegExp, string][] = [
  [/^_ga($|_)|^_gid$|^_gat/, 'Google Analytics'],
  [/^_gcl_/, 'Google Ads'],
  [/^_fbp$|^_fbc$|^fr$/, 'Meta (Facebook)'],
  [/^_shopify_(y|s|sa_t|sa_p)$/, 'Shopify analytics'],
  [/^_hj/, 'Hotjar'],
  [/^_clck$|^_clsk$|^_uet/, 'Microsoft Clarity / Ads'],
  [/^__hstc$|^hubspotutk$|^__hssc$|^__hssrc$/, 'HubSpot'],
  [/^_pin_unauth$|^_pinterest_/, 'Pinterest'],
  [/^_ttp$|^_tt_/, 'TikTok'],
  [/^__kla_id$/, 'Klaviyo'],
  [/^ajs_anonymous_id$|^ajs_user_id$/, 'Segment'],
  [/^mp_/, 'Mixpanel'],
  [/^_li|^li_/, 'LinkedIn'],
];

function trackerFor(name: string): string | undefined {
  return TRACKING.find(([re]) => re.test(name))?.[1];
}

/** Problems for cookies not seen earlier in this scan. `seen` is shared across pages. */
export function cookieIssues(cookies: string[], pageUrl: string, seen: Set<string>): Issue[] {
  const https = pageUrl.startsWith('https:');
  const tracking: IssueNode[] = [];
  const flags: IssueNode[] = [];
  for (const c of cookies) {
    const [name, ...attrs] = c.split('|');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const who = trackerFor(name);
    if (who) tracking.push({ selector: 'Set-Cookie', html: name, note: `${name} (${who}), set by the server on the first visit` });
    const missing = [
      https && !attrs.includes('secure') ? 'Secure' : '',
      !attrs.some((a) => a.startsWith('samesite=')) ? 'SameSite' : '',
    ].filter(Boolean);
    if (missing.length) flags.push({ selector: 'Set-Cookie', html: name, note: `${name}: no ${missing.join(' or ')}` });
  }
  const out: Issue[] = [];
  if (tracking.length) out.push(ruleIssue('priv-cookies-before-consent', tracking));
  if (flags.length) out.push(ruleIssue('priv-cookie-flags', flags.slice(0, 20)));
  return out;
}
