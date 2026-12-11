import { useEffect } from 'react';
import { CATEGORY_INFO, type Category } from '../shared/types';
import { RULES } from '../engine/rules';
import { useRoute } from '../ui/common';
import { DISCLAIMER } from '../shared/disclaimer';

export function GuideView() {
  const route = useRoute();
  useEffect(() => {
    if (route[1]) document.getElementById(route[1])?.scrollIntoView();
  }, [route]);
  const own = (Object.keys(CATEGORY_INFO) as Category[]).map((c) => ({ c, rules: Object.entries(RULES).filter(([, r]) => r.category === c) }));
  return (
    <article className="page guide">
      <h1>Guide</h1>
      <p className="muted">Everything the scanner does, in plain words.</p>

      <nav aria-label="On this page" className="panel" style={{ marginTop: 16 }}>
        <b>On this page</b>
        <ul style={{ columns: 2, margin: '8px 0 0' }}>
          <li><a href="#/guide/check">Check a website</a></li>
          <li><a href="#/guide/long">Long scans</a></li>
          <li><a href="#/guide/ai">Fixing with Claude Code or another agent</a></li>
          <li><a href="#/guide/reports">Reports</a></li>
          <li><a href="#/guide/schedule">Scheduled scans, email and chat</a></li>
          <li><a href="#/guide/checks">What gets checked</a></li>
          <li><a href="#/guide/ai-search">AI search and shopping agents</a></li>
          <li><a href="#/guide/standards">WCAG 2.2, WCAG 3 and the ADA</a></li>
          <li><a href="#/guide/limits">What a scan cannot tell you</a></li>
          <li><a href="#/guide/privacy">Privacy</a></li>
        </ul>
      </nav>

      <h2 id="check">Check a website</h2>
      <ol>
        <li>Type your website address in the bar at the top.</li>
        <li>In the box at the start of the address bar, pick how much to check:
          <ul>
            <li><b>Whole site</b>: every page the scanner can reach by following links.</li>
            <li><b>This folder only</b>: only pages under the address you typed, e.g. everything under /products/.</li>
            <li><b>One page</b>: just that one page (and its links and images).</li>
            <li><b>Page + its links</b>: that page plus the pages it links to.</li>
          </ul>
        </li>
        <li>Press <b>Start check</b>. Change the page limit, WCAG level and areas in <a href="#/options">Scan options</a>.</li>
      </ol>
      <p>You can also check a folder of site files, or pasted HTML, from the start page.</p>

      <h2 id="long">Long scans</h2>
      <ul>
        <li>A shop with thousands of pages can take several hours. The bar at the top of the scan screen shows pages and links done, time so far, time left and problems found so far. Press More details to see more.</li>
        <li><b>Pause</b> any time, and <b>Resume</b> later. <b>Stop and see results</b> builds a report from what was checked so far.</li>
        <li>Your computer will not go to sleep while a scan runs.</li>
        <li>The scanner saves a resume point every minute or two. If the app closes, the computer restarts or the power goes out, open the app and press <b>Resume scan</b>.</li>
        <li>You can close the progress box and look at old reports; the scan keeps going (a small preview shows in the corner).</li>
        <li><b>Speed limit</b> (Scan options): Gentle, 1 request a second, is the default and safe for most shops. If the site says "too many requests", the scanner slows down by itself and tries again, instead of marking pages broken. Links to other websites have their own limit.</li>
        <li><b>Most pages to scan</b>: pick <b>Whole site (no limit)</b> to check every page, or set a number.</li>
      </ul>

      <h2 id="ai">Fixing with Claude Code or another agent</h2>
      <ol>
        <li>Open a report and press <b>Fix with AI</b> (or <b>Download</b>, then <b>Fix plan for AI</b>).</li>
        <li>Save <code>ACCESSIBILITY-FIXES.md</code> in your website's project folder.</li>
        <li>Copy the prompt the scanner gives you and paste it into Claude Code (or Cursor, Copilot, Codex, Aider).</li>
        <li>Check what the agent changed, publish, and scan again.</li>
      </ol>
      <p>The fix plan lists each distinct problem element once, with its CSS selector, HTML, why it matters, how to fix it and the pages it is on. When the same element shows up on hundreds of pages it says so: that is a shared template (header, footer, product card) to fix once.</p>
      <p>On a website builder (Shopify, Wix, Squarespace) without code access? Use the fix plan as a to-do list in the theme editor, or give it to your web person.</p>

      <h2 id="reports">Reports</h2>
      <ul>
        <li>Every scan is saved automatically under <a href="#/reports">Reports</a>.</li>
        <li>Reports are small. A problem that repeats on every page (like a logo without alt text in the header) is stored once with a list of pages, and the file is compressed. A 5,000-page scan is usually a few megabytes and opens in seconds.</li>
        <li>They still hold everything an agent needs: every distinct element, its selector and HTML, the pages it is on, the rule, the standard and how to fix it.</li>
        <li>On a report, <b>Download</b>, then <b>Report file to send or keep</b>, saves a copy you can keep or send to someone. The same button is on each line under <a href="#/reports">Reports</a>. The other person opens it in their own copy of this app with <b>Open a report file</b>, at the top of Reports.</li>
        <li>When you scan the same site again, the report shows what changed since last time.</li>
        <li>Problems are grouped by WCAG level (A, AA, AAA), then accessibility best practices, then other website problems. Inside each group the highest priority comes first. Level says how strict a rule is; priority says how much it hurts visitors, so an AAA problem can still be High.</li>
        <li>Spelling: names and trade words that are spelled right can be added in <a href="#/options">Scan options</a>, under <b>Spelling: words that are right</b>. Each website has its own list.</li>
      </ul>

      <h2 id="schedule">Scheduled scans, email and chat</h2>
      <p>On the <a href="#/schedule">Schedule</a> page, pick a site, how often and what time. Your computer starts the scan for you (Task Scheduler on Windows, launchd on Mac, cron on Linux), stays awake until it ends, the report is saved, and the app closes. The same page has step-by-step setup for Gmail, Microsoft 365, Outlook.com, Yahoo, iCloud and other email, and for Slack, Microsoft Teams and Discord messages, each with a test button.</p>

      <h2 id="checks">What gets checked</h2>
      <p><b>Accessibility</b> uses axe-core, the open-source engine behind many commercial tools: about 90 rules for WCAG 2.0, 2.1 and 2.2 (A, AA, optional AAA) plus best practices. The scanner adds these checks of its own:</p>
      {own.map(({ c, rules }) => rules.length > 0 && (
        <div key={c}>
          <h3 style={{ marginTop: 16 }}>{CATEGORY_INFO[c].label}</h3>
          <ul>{rules.map(([id, r]) => <li key={id}>{r.title} <span className="faint">({id})</span></li>)}</ul>
        </div>
      ))}

      <h2 id="ai-search">AI search and shopping agents</h2>
      <p>More people now ask ChatGPT, Google's AI answers or Perplexity instead of searching, and AI "agents" shop for them. These checks show whether those tools can find, read and understand your site:</p>
      <ul>
        <li><b>robots.txt</b> does not block AI crawlers (GPTBot, ClaudeBot, PerplexityBot, Google-Extended and others). Blocking them is your choice, so this shows under "Needs manual review".</li>
        <li><b>Structured data</b> (schema.org JSON-LD) says what each page is: your business, products with price and stock, breadcrumbs. It must be valid.</li>
        <li><b>Content is in the HTML</b>, not only built by JavaScript, because many AI crawlers do not run scripts.</li>
        <li><b>A sitemap</b> lists every page, and an optional <b>llms.txt</b> gives AI tools a short summary of the site.</li>
        <li>No <b>noai / nosnippet</b> tags, unless you want to stay out of AI answers.</li>
      </ul>
      <p>Clear titles, descriptions, headings, link text and image alt text (checked in the other areas) help AI tools as much as people.</p>

      <h2 id="standards">WCAG 2.2, WCAG 3 and the ADA</h2>
      <ul>
        <li><b>WCAG 2.1 / 2.2 level AA</b> is what ADA settlements, demand letters and the US Department of Justice's 2024 rule for state and local governments point to. The default target is WCAG 2.2 AA. Every scan checks all three levels (A, AA and AAA) anyway: many AAA fixes cost nothing and lower the error count.</li>
        <li><b>WCAG 3</b> is a working draft from the W3C (github.com/w3c/wcag3), not a legal standard yet. Each problem shows where it fits in the draft. Pick <b>WCAG 3 draft</b> in Scan options to also run the draft's extra checks (line spacing, line length, justified and all-capital text, pages without headings) along with every WCAG 2.2 check.</li>
        <li><b>Section 508</b> (US federal) and <b>EN 301 549</b> (Europe) are noted where they apply.</li>
      </ul>
      <p className="callout warn">Problems marked <b>Often in ADA letters</b> (missing alt text, unlabeled forms and buttons, empty links, low contrast, missing page language) are the ones most often listed in demand letters. Fix those first.</p>

      <h2 id="limits">What a scan cannot tell you</h2>
      <p>Automated tools catch roughly a third of accessibility problems. After fixing, spend 15 minutes on these by hand:</p>
      <ul>
        <li>Use the site with only the keyboard: Tab through every link, menu, form and pop-up. Can you see where you are? Can you close pop-ups with Esc?</li>
        <li>Is the alt text accurate? (A tool knows alt text exists, not that it is right.)</li>
        <li>Zoom the browser to 200%. Does everything still fit and work?</li>
        <li>Videos have captions that are correct. The scan lists the players it finds, but cannot watch them.</li>
        <li>PDFs read in the right order. The scan checks that a PDF has tags, a language, a title and real text, not that the tags are right.</li>
        <li>Send each form with a mistake in it. Is every error explained in words, next to its field? The scan never sends a form.</li>
        <li>Booking forms, chat boxes, maps and other tools that come from another company. The desktop app opens each one (a tool that builds itself with scripts in a window you do not see) and checks it. What it finds counts in your score, marked as another company's code. The tool is checked on its own, not as it sits in your page, so try each one by hand too. The report has a ready-made email for each company.</li>
        <li>Pages behind a login, unless you sign in first under <a href="#/options">Scan options</a> (desktop app). Without that, the scan only sees what a signed-out visitor sees. Signed in, it leaves out links that look like Sign out, Delete or Cancel, so check those pages by hand.</li>
        <li>Try a screen reader: NVDA (free, Windows) or VoiceOver (built into Mac and iPhone).</li>
      </ul>
      <p><b>No guarantee.</b> {DISCLAIMER} If you receive a demand letter, talk to a lawyer.</p>

      <h2 id="privacy">Privacy</h2>
      <p>Everything runs on your computer. Pages are checked in a locked-down frame with their scripts off (unless you turn them on, or a page is empty without them). Reports, settings and email passwords stay in the app's folder on this computer. Nothing is sent anywhere except the reports you choose to email or post to chat. When it starts, the app asks GitHub if a newer version is out; no information about you or your scans is sent.</p>
      <p><b>Signing in to a site.</b> If you use "Pages behind a login", you type your password into the website itself, in a separate window. The app never sees it and never saves it. The website's sign-in cookies stay in that window's own browser storage on this computer, apart from the rest of the app, and only the cookies of the site being scanned are used, for that scan only. The site in that window cannot use any part of the app. A report made while signed in can show parts of the signed-in pages, such as a name or an order, so think before you share it. "Forget saved sign-ins" removes them all.</p>
      <p><b>Tools from other companies.</b> To check a booking form or chat box that sits in a frame, the app opens the tool's own address, the same address your page already loads for every visitor. It does so in a private window that keeps nothing, has none of your sign-ins, shows no pop-ups and plays no sound.</p>

      <h2 id="updates">Updates</h2>
      <p>When a new version is out, a bar at the top says so. Click <b>Update now</b>: the app gets the new version, installs it and restarts. Your reports and settings are kept. Updates are signed, and the app refuses one that is not. It never updates in the middle of a scan or a scheduled run. Versions before 0.3.5 cannot update themselves: install 0.3.5 or later once by hand.</p>
    </article>
  );
}
