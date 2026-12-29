// A privacy page that speaks about California rights must, for some businesses, offer more
// than an email address to ask about personal data (from January 1, 2027). A made-up site
// with one page that gives only an email address, and pages that must NOT be listed.
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8890, PORT = 8891;
const SITE = `http://requests.localhost:${PORT}`;
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<header><nav><a href="/">Home</a> <a href="/contact">Contact us</a></nav></header><main><h1>${title}</h1>${body}</main>
<footer><a href="/privacy-mail">Privacy policy</a><form action="/news"><label>Email for news <input type="email" name="email" autocomplete="email"></label><button>Join</button></form></footer></body></html>`;
const RIGHTS = '<p>California residents can ask to see, correct or delete their personal information.</p>';
const MAIL = '<p>To make a request, write to <a href="mailto:privacy@example.com">privacy@example.com</a>.</p>';

// Listed: only an email address. The menu's "Contact us" and the news form in the footer do not count.
const listed = {
  '/privacy-mail': page('Privacy policy of the shop', RIGHTS + MAIL),
  '/privacy-typed': page('Privacy notice of the shop', RIGHTS + '<p>Write to privacy@example.com to make a request.</p>'),
};
// Not listed.
const fine = {
  '/privacy-form': ['a form on the page', page('Privacy policy with a form', RIGHTS + MAIL + '<form action="/ask"><label>Your name <input name="n" autocomplete="name"></label><label>What do you want? <textarea name="t"></textarea></label><button>Send</button></form>')],
  '/privacy-link': ['a link to a request page', page('Privacy policy with a link', RIGHTS + MAIL + '<p><a href="/ask">Submit a privacy request</a></p>')],
  '/privacy-contact': ['a contact link in the text', page('Privacy policy and contact', RIGHTS + MAIL + '<p>Or use our <a href="/contact">contact page</a>.</p>')],
  '/privacy-phone': ['a phone number', page('Privacy policy with a phone', RIGHTS + MAIL + '<p>Or call 1-800-555-0100.</p>')],
  '/privacy-words': ['a web form named in the text', page('Privacy policy with words', RIGHTS + MAIL + '<p>You can also use the web form in your account.</p>')],
  '/privacy-other': ['a page that does not speak about California', page('Privacy policy of a club', '<p>We keep your name and address.</p>' + MAIL)],
  '/shipping': ['a page that is not about privacy', page('Shipping to the west', RIGHTS + MAIL)],
};
const pages = {
  '/': page('Made-up online shop', '<ul>' + [...Object.keys(listed), ...Object.keys(fine)].map((p) => `<li><a href="${p}">Page ${p.slice(1)}</a></li>`).join('') + '</ul>'),
  '/contact': page('Contact the shop', '<p>Say hello.</p>'), '/ask': page('Ask the shop here', '<p>Ask us.</p>'), '/news': page('News from the shop', '<p>News.</p>'),
  ...listed, ...Object.fromEntries(Object.entries(fine).map(([k, v]) => [k, v[1]])),
};

await serveApp(APP);
await serve(PORT, (req, res) => {
  const html = pages[new URL(req.url, 'http://x').pathname];
  res.writeHead(html ? 200 : 404, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(html ?? '<!doctype html><title>404</title>');
});
const { report, errors } = await scan(APP, SITE + '/', { maxPages: 0 });
want(errors.length === 0, 'the scan ran without an error', errors);
const seen = report.pages.map((p) => p.url);
want([...Object.keys(listed), ...Object.keys(fine)].every((p) => seen.includes(SITE + p)), 'every page was checked', seen);
const hits = findings(report, 'priv-requests-email-only');
for (const p of Object.keys(listed)) want(hits.some((h) => h.startsWith(SITE + p + ' | review')), `${p}: only an email address is listed, for a person to check`, hits);
for (const [p, [why]] of Object.entries(fine)) want(!hits.some((h) => h.startsWith(SITE + p + ' ')), `${p}: not listed (${why})`, hits);
want(hits.length === Object.keys(listed).length, 'nothing else is listed', hits);
await done();
