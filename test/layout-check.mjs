// Checks what the scan sees ON a page beyond the normal desktop view, on test/sample-layout
// (a made-up kayak club site):
// - a phone-size screen (320px wide, the same as 400% zoom): sideways scrolling, and
//   problems in things only phones show;
// - text that is cut off when its spacing is widened;
// - videos, slide shows and animations that move with no way to pause them;
// - players and tools from other websites (reported for a person to check);
// - parts that are hidden until opened: tab panels, pop-ups, sub-menus, folded sections.
// Every case has a twin that must NOT be reported.
// Self-contained: starts its own servers on ports 8835-8836. Run `npm run build` first.
import { join } from 'node:path';
import { here, serve, serveApp, staticSite, scan, findings, want, done } from './lib.mjs';

const APP = 8835, SITE = 8836;
await serveApp(APP);
await serve(SITE, staticSite(join(here, 'sample-layout'), SITE));

const { report, errors } = await scan(APP, `http://localhost:${SITE}/`, { sitemap: false });
const base = `http://localhost:${SITE}/`;
console.log('pages checked:', report.pages.map((p) => p.url.replace(base, '/')).join(', '));
want(report.pages.filter((p) => !p.error).length === 10, 'all 10 pages were checked', report.pages.map((p) => [p.url, p.error]));
want(!errors.length, 'no errors in the app while scanning', errors);

/** Findings of a rule on one page ("" = the home page), as text lines. */
const on = (rule, page) => findings(report, rule).filter((l) => l.startsWith(base + page + ' |'));
const hit = (lines, id) => lines.some((l) => l.includes('#' + id));
const NEW = ['a11y-reflow', 'a11y-text-spacing', 'a11y-motion-no-pause', 'a11y-embedded-media', 'a11y-frame-not-checked'];

// ---- phone-size screen and zoom
let l = on('a11y-reflow', 'wide.html');
console.log(l.join('\n'));
want(hit(l, 'fixed-box'), 'a fixed-width box that sticks out of a phone screen is reported');
want(!hit(l, 'scroll-box-inner') && !hit(l, 'scroll-box'), 'a wide thing in its own scrolling box is not reported');
want(!hit(l, 'tide-table'), 'a wide data table is not reported');
want(!hit(l, 'drawer'), 'a slide-in menu waiting off screen, and what is inside it, is not reported');
l = on('use-spelling', 'words.html');
console.log(l.join('\n'));
want(l.some((x) => x.includes('"definately"')) && !l.some((x) => x.includes('"seperate"')), 'the phone-size look does not leak: spelling reads the page as a normal screen shows it');
l = on('button-name', '');
console.log(l.join('\n'));
want(hit(l, 'menu-btn') && l.some((x) => /phone-size screen/.test(x)), 'a menu button only phones show is checked (it has no name)');

// ---- wider text spacing
l = on('a11y-text-spacing', 'spacing.html');
console.log(l.join('\n'));
want(hit(l, 'tight-box'), 'a fixed-height box that cuts its text with wider spacing is reported');
want(!hit(l, 'roomy-box'), 'a box that grows with its text is not reported');
want(!hit(l, 'already-cut'), 'a box that cuts its text on purpose already is not reported');

// ---- moving content
l = on('a11y-motion-no-pause', 'motion.html');
console.log(l.join('\n'));
want(hit(l, 'hero-video'), 'a looping video with no controls is reported');
want(!hit(l, 'ok-video'), 'a video with controls is not reported');
want(l.some((x) => x.includes('| #slides |')) && !hit(l, 'slides-ok'), 'a slide show with no pause button is reported; one with a pause button is not');
want(hit(l, 'slick-auto') && !hit(l, 'slick-still'), 'a slide show is only reported when its settings say it starts by itself');
l = on('a11y-motion-no-pause', 'animation.html');
console.log(l.join('\n'));
want(hit(l, 'ticker'), 'an animation that never stops is reported, even with the word "stop" in a link on the page');
want(!hit(l, 'spinner'), 'a "please wait" spinner is not reported');
want(!hit(l, 'welcome'), 'a one-second animation is not reported');
want(hit(l, 'banner'), 'a moving "download" banner is reported (it is not a "please wait" sign)');
want(!hit(l, 'fade'), 'a slow fade that plays once is not reported');
want(on('a11y-motion-no-pause', 'calm.html').length === 0, 'an animation on a site that handles "reduce motion" is not reported');

// ---- players and tools from other websites
l = on('a11y-embedded-media', 'embeds.html');
console.log(l.join('\n'));
want(hit(l, 'film') && hit(l, 'podcast') && l.every((x) => x.includes('| review |')), 'a video player and an audio player are listed for a person to check');
l = on('a11y-frame-not-checked', 'embeds.html');
console.log(l.join('\n'));
want(hit(l, 'booking') && l.some((x) => x.includes('booking.example.net')), 'a booking tool from another company is listed as not checked');
want(!hit(l, 'tracker') && !hit(l, 'film'), 'a hidden tracking frame is not listed, and the video is not listed twice');

// ---- parts hidden until opened
const alt = on('image-alt', 'hidden.html');
console.log(alt.join('\n'));
want(hit(alt, 'panel-img') && alt.some((x) => x.includes('panel-img') && /hidden until it is opened/.test(x)), 'a picture in a closed tab is checked');
want(hit(alt, 'details-img'), 'a picture in a folded section is checked');
want(hit(alt, 'dialog-img'), 'a picture in a closed pop-up window is checked');
want(hit(alt, 'faq-open-img') && hit(alt, 'faq-closed-img'), 'folded sections that share a name are all checked, the open one too');
want(hit(alt, 'until-img'), 'a part hidden "until found" is checked');
want(hit(on('button-name', 'hidden.html'), 'panel-btn'), 'a button in a closed tab is checked');
want(hit(on('link-name', 'hidden.html'), 'sub-empty-link'), 'a link in a closed sub-menu is checked');
const everything = report.pages.flatMap((p) => p.issues.flatMap((i) => i.nodes.map((n) => p.url + ' ' + i.rule + ' ' + n.selector)));
want(!everything.some((x) => x.includes('honeypot')), 'a hidden spam trap is not reported', everything.filter((x) => x.includes('honeypot')));

// ---- the page with nothing wrong
const clean = NEW.flatMap((r) => on(r, 'fits.html'));
want(clean.length === 0, 'the page with nothing wrong gets none of the new findings', clean);

await done();
