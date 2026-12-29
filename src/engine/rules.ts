import type { Category, Severity } from '../shared/types';

export interface RuleMeta {
  category: Category;
  severity: Severity;
  kind?: 'violation' | 'review';
  title: string;
  why: string;
  fix: string;
  standards?: string[];
  wcagLevel?: 'A' | 'AA' | 'AAA';
  commonlyCited?: boolean;
  /** Only checked when the WCAG 3 draft is chosen. */
  wcag3Only?: boolean;
}

// Site Accessibility Scanner's own checks. axe-core supplies the main accessibility rules;
// these cover the general web problems and a few accessibility gaps.
export const RULES: Record<string, RuleMeta> = {
  // ---- Accessibility extras ----
  'a11y-placeholder-only-label': {
    category: 'accessibility', severity: 'serious',
    title: 'Form field uses placeholder text as its only label',
    why: 'Placeholder text disappears as soon as someone types, is often low contrast, and some screen readers skip it. Form labels are one of the most-cited problems in ADA demand letters.',
    fix: 'Add a visible <label for="fieldId"> for the field (or aria-labelledby pointing at visible text). Keep the placeholder only as an example value.',
    standards: ['WCAG 2.0 A 3.3.2', 'WCAG 2.0 A 1.3.1'], wcagLevel: 'A', commonlyCited: true,
  },
  'a11y-autocomplete-missing': {
    category: 'accessibility', severity: 'moderate',
    title: 'Personal-info field has no autocomplete attribute',
    why: 'WCAG 2.1 asks that fields for name, email, phone and address say what they hold, so browsers and assistive tech can fill them in for people with memory or motor disabilities.',
    fix: 'Add the matching autocomplete value, e.g. autocomplete="email", "tel", "given-name", "family-name", "street-address", "postal-code".',
    standards: ['WCAG 2.1 AA 1.3.5'], wcagLevel: 'AA',
  },
  'a11y-icon-contrast': {
    category: 'accessibility', severity: 'moderate',
    title: 'Icon does not stand out enough from its background',
    why: 'Icons such as arrows, menu and search symbols need a contrast of at least 3:1, or people with low vision cannot see them.',
    fix: 'Darken (or lighten) the icon colour, or its background, until the contrast is at least 3:1.',
    standards: ['WCAG 2.1 AA 1.4.11'], wcagLevel: 'AA',
  },
  'a11y-pdf-link': {
    category: 'accessibility', severity: 'minor', kind: 'review',
    title: 'Links to PDF files: the PDFs must be accessible too',
    why: 'PDF menus, forms and brochures are often named in ADA complaints. Scanned or untagged PDFs cannot be read by screen readers.',
    fix: 'Check each linked PDF is tagged and readable, or offer the same content as a normal web page. Add "(PDF)" to the link text.',
    standards: ['WCAG 2.0 A 1.1.1', 'WCAG 2.0 A 1.3.1'], wcagLevel: 'A',
  },
  'pdf-image-only': {
    category: 'accessibility', severity: 'critical',
    title: 'PDF is a picture of text: screen readers get nothing',
    why: 'This PDF holds no real text, only pictures of pages (usually a scan). A screen reader has nothing to read, and people cannot search, resize or copy the words.',
    fix: 'Publish the same content as a web page, or run text recognition (OCR) on the file and then tag it. Better still, export again from the source file (Word, InDesign, Google Docs) with tags / accessibility turned on.',
    standards: ['WCAG 2.0 A 1.1.1', 'WCAG 2.0 AA 1.4.5'], wcagLevel: 'A', commonlyCited: true,
  },
  'pdf-not-tagged': {
    category: 'accessibility', severity: 'serious',
    title: 'PDF has no tags: screen readers cannot follow it',
    why: 'Tags tell a screen reader which text is a heading, a list or a table, and in what order to read it. Without them the PDF is read as one jumble.',
    fix: 'Export again from the source file (Word, InDesign, Google Docs) with tags / accessibility turned on, or add tags in a PDF editor. Or publish the same content as a web page.',
    standards: ['WCAG 2.0 A 1.3.1', 'WCAG 2.0 A 4.1.2'], wcagLevel: 'A', commonlyCited: true,
  },
  'pdf-no-language': {
    category: 'accessibility', severity: 'moderate',
    title: 'PDF does not say what language it is in',
    why: 'Screen readers pick a voice and pronunciation from the document language. With none set, words may be read in the wrong accent.',
    fix: 'Set the document language (for example English) when you export from the source file, or in the PDF\'s document properties.',
    standards: ['WCAG 2.0 A 3.1.1'], wcagLevel: 'A',
  },
  'pdf-no-title': {
    category: 'accessibility', severity: 'moderate',
    title: 'PDF has no title',
    why: 'Browsers and screen readers show the title to tell people which document they opened. Without one they see only a file name.',
    fix: 'Fill in the title when you export from the source file (Word, InDesign, Google Docs), and set the PDF to show the title rather than the file name.',
    standards: ['WCAG 2.0 A 2.4.2'], wcagLevel: 'A',
  },
  'a11y-new-window-unwarned': {
    category: 'accessibility', severity: 'minor',
    title: 'Link opens a new window without warning',
    why: 'A new tab with no warning confuses screen-reader and keyboard users: the Back button stops working.',
    fix: 'Remove target="_blank", or tell people: add visible text or an icon with a text alternative such as "(opens in a new tab)".',
    standards: ['WCAG 2.0 AAA 3.2.5', 'WCAG technique G201'], wcagLevel: 'AAA',
  },
  'a11y-meta-refresh': {
    category: 'accessibility', severity: 'critical',
    title: 'Page reloads or redirects itself on a timer',
    why: 'A timed refresh moves people away before they finish reading, and resets screen readers to the top.',
    fix: 'Remove <meta http-equiv="refresh">. Use a server redirect (301) instead, or let people choose when to reload.',
    standards: ['WCAG 2.0 A 2.2.1', 'WCAG 2.0 AAA 3.2.5'], wcagLevel: 'A',
  },
  'a11y-small-text': {
    category: 'accessibility', severity: 'minor',
    title: 'Very small text (under 12px)',
    why: 'Tiny text is hard to read for people with low vision and on phones.',
    fix: 'Use at least 12px (ideally 16px for body text). Use rem units so text grows with the user\'s settings.',
    standards: ['WCAG 2.0 AA 1.4.4 (related)'],
  },

  'a11y-focus-not-visible': {
    category: 'accessibility', severity: 'serious',
    title: 'Keyboard focus is invisible',
    why: 'People who use a keyboard cannot see which link or button they are on when the focus outline is removed (often with outline: none).',
    fix: 'Do not remove the focus outline. If the design needs a different look, add a clear :focus-visible style (e.g. a 2px outline with 3:1 contrast).',
    standards: ['WCAG 2.0 AA 2.4.7', 'WCAG 2.2 AA 2.4.11'], wcagLevel: 'AA', commonlyCited: true,
  },

  // ---- WCAG 3 draft only ----
  'wcag3-tight-lines': {
    category: 'accessibility', severity: 'moderate', wcag3Only: true,
    title: 'Lines of text are packed too tightly',
    why: 'The WCAG 3 draft asks for readable blocks of text. Tight line spacing is hard for people with dyslexia or low vision.',
    fix: 'Set line-height to at least 1.5 for paragraphs and lists.',
  },
  'wcag3-long-lines': {
    category: 'accessibility', severity: 'minor', wcag3Only: true,
    title: 'Lines of text are very long',
    why: 'Very long lines make it easy to lose your place, especially with reading or attention difficulties.',
    fix: 'Make the text column narrower, about 70 to 80 characters wide, and keep the page balanced: narrow the whole content area and centre it (for example max-width: 75ch and margin-inline: auto on the container that holds the text, headings and images), so they stay lined up. Do not set max-width on paragraphs alone inside a wide area: that leaves a big empty space beside the text.',
  },
  'wcag3-justified-text': {
    category: 'accessibility', severity: 'minor', wcag3Only: true,
    title: 'Text is justified (straight on both sides)',
    why: 'Justified text makes uneven gaps between words that are hard for people with dyslexia.',
    fix: 'Use text-align: left (or start) for body text.',
  },
  'wcag3-all-caps': {
    category: 'accessibility', severity: 'minor', wcag3Only: true,
    title: 'Long text set in capital letters',
    why: 'Whole sentences in capitals are slower to read and some screen readers spell them out.',
    fix: 'Write the text in normal case; keep capitals for short labels only.',
  },
  'wcag3-no-headings': {
    category: 'accessibility', severity: 'moderate', wcag3Only: true,
    title: 'Long page with no headings',
    why: 'Headings let screen-reader users and skimmers jump to the part they need. The WCAG 3 draft asks for a heading structure.',
    fix: 'Break the content into sections with <h2> / <h3> headings that say what each section is about.',
  },

  // ---- Broken links ----
  'link-broken': {
    category: 'links', severity: 'serious',
    title: 'Broken link',
    why: 'Visitors and search engines hit an error page. Broken links make a site look abandoned.',
    fix: 'Point the link at the right page, or remove it. If the page moved, add a redirect from the old address.',
  },
  'resource-broken': {
    category: 'links', severity: 'serious',
    title: 'Missing image, script or style file',
    why: 'Part of the page fails to load, so it looks or works wrong.',
    fix: 'Fix the file path, or upload the missing file.',
  },
  'link-unreachable': {
    category: 'links', severity: 'moderate', kind: 'review',
    title: 'Link to another site that could not be confirmed',
    why: 'The other site did not answer, or would not tell a program whether the page is there. Many sites (social media most of all) do this to scanners, while the link works fine in a browser. It may also be dead.',
    fix: 'Open the link yourself. If it is dead, remove or replace it.',
  },
  'link-empty': {
    category: 'links', severity: 'minor',
    title: 'Link goes nowhere (href="#" or empty)',
    why: 'A link that does nothing confuses everyone, and screen readers still announce it as a link.',
    fix: 'Give it a real destination. If it runs a script, use a <button type="button"> instead.',
  },
  'link-javascript': {
    category: 'links', severity: 'minor',
    title: 'Link uses "javascript:" instead of an address',
    why: 'These links fail when scripts are off or slow, cannot be opened in a new tab, and are not real links.',
    fix: 'Use a <button type="button"> with an event listener, or a real href.',
  },
  'link-local': {
    category: 'links', severity: 'serious',
    title: 'Link points at a local or test address',
    why: 'Links to localhost, file:// or a C:\\ path only work on the developer\'s computer.',
    fix: 'Replace with the live address or a relative path.',
  },

  // ---- Search engines ----
  'seo-title-length': {
    category: 'search', severity: 'minor',
    title: 'Page title is too short or too long',
    why: 'Search results show about 50-60 characters. Short titles waste the space; long ones get cut off.',
    fix: 'Write a unique title of 15-60 characters: what the page is, then the business name.',
  },
  'seo-description-missing': {
    category: 'search', severity: 'moderate',
    title: 'No meta description',
    why: 'Search engines show the description under your link. Without one they pick random text from the page.',
    fix: 'Add <meta name="description" content="..."> with 70-160 characters that sum up the page.',
  },
  'seo-description-length': {
    category: 'search', severity: 'minor',
    title: 'Meta description is too short or too long',
    why: 'Very short descriptions get replaced by search engines; long ones are cut off.',
    fix: 'Keep the description between 70 and 160 characters.',
  },
  'seo-multiple-h1': {
    category: 'search', severity: 'minor',
    title: 'More than one top-level heading (h1), or the h1 is not at the top',
    why: 'One h1, before the other headings, tells search engines and screen-reader users what the page is about. Hidden h1s are listed too (a slide show often has one per slide), and so is an h1 under a smaller heading. A page with one h1 that shows and others switched off with display: none is not reported.',
    fix: 'Keep one <h1> for the page topic, above the other headings. Change the others to <h2> or lower. A logo is not a heading on every page.',
  },
  'seo-canonical-missing': {
    category: 'search', severity: 'minor',
    title: 'No canonical address',
    why: 'If a page can be reached at several addresses, search engines may split its ranking.',
    fix: 'Add <link rel="canonical" href="https://your-site/page-address"> in the <head>.',
  },
  'seo-noindex': {
    category: 'search', severity: 'serious', kind: 'review',
    title: 'Page tells search engines not to list it',
    why: 'A "noindex" tag hides the page from Google. Often left on by mistake after a site launch.',
    fix: 'If the page should be found, remove "noindex" from the robots meta tag.',
  },
  'seo-duplicate-title': {
    category: 'search', severity: 'moderate',
    title: 'Same title used on several pages',
    why: 'Search engines and screen-reader users cannot tell the pages apart.',
    fix: 'Give each page its own title that describes that page.',
  },
  'seo-duplicate-description': {
    category: 'search', severity: 'minor',
    title: 'Same meta description used on several pages',
    why: 'Copy-paste descriptions make every result look the same.',
    fix: 'Write a short, unique description for each page.',
  },
  'seo-social-tags-missing': {
    category: 'search', severity: 'minor',
    title: 'No social sharing tags (Open Graph)',
    why: 'When someone shares the page, Facebook, LinkedIn and messaging apps show no picture or a poor title.',
    fix: 'Add og:title, og:description and og:image meta tags in the <head>.',
  },
  'seo-img-alt-stuffed': {
    category: 'search', severity: 'minor',
    title: 'Image alt text that is very long or a list of keywords',
    why: 'Alt text should say what the picture shows, in a sentence or less. Google\'s image guidance warns against stuffing alt text with keywords: lists of names, categories and shop names joined by dashes or bars ("Tent - Camping - Shelters - Shop") can count as spam, and screen readers read the whole list out.',
    fix: 'Describe the picture in plain words, under 150 characters (for example "Green two-person tent pitched by a lake"). Leave categories and the shop name out.',
    standards: ['WCAG 2.0 A 1.1.1'], wcagLevel: 'A',
  },
  'seo-url-underscores': {
    category: 'search', severity: 'minor',
    title: 'Page address uses underscores between words',
    why: 'Google\'s advice for page addresses is to use hyphens (-) between words, not underscores (_). Hyphens help search engines and people see the separate words.',
    fix: 'Use hyphens in new page addresses. Changing an old address needs a redirect from the old one, so only do it when it is worth it.',
  },
  'seo-img-alt-filename': {
    category: 'search', severity: 'minor',
    title: 'Image alt text looks like a file name',
    why: 'Alt text such as "IMG_2041.jpg" helps nobody: not screen readers, not search engines.',
    fix: 'Describe what the image shows or does, in a few words.',
    standards: ['WCAG 2.0 A 1.1.1'], wcagLevel: 'A',
  },

  // ---- Code standards ----
  'std-doctype-missing': {
    category: 'standards', severity: 'moderate',
    title: 'Missing <!DOCTYPE html>',
    why: 'Without it, browsers use "quirks mode" and lay the page out in old, inconsistent ways.',
    fix: 'Put <!DOCTYPE html> as the very first line of the page.',
  },
  'std-charset-missing': {
    category: 'standards', severity: 'moderate',
    title: 'No character set declared',
    why: 'Without <meta charset="utf-8">, accented letters and symbols can show as garbage.',
    fix: 'Add <meta charset="utf-8"> as the first tag inside <head>.',
  },
  'std-deprecated-element': {
    category: 'standards', severity: 'moderate',
    title: 'Obsolete HTML element',
    why: 'Tags like <font>, <center> and <marquee> were removed from HTML. They may stop working and often cause accessibility problems.',
    fix: 'Replace with modern HTML and CSS (e.g. <center> -> CSS text-align; <font> -> CSS font rules).',
  },
  'std-deprecated-attribute': {
    category: 'standards', severity: 'minor',
    title: 'Obsolete layout attribute',
    why: 'Attributes like align, bgcolor and valign are no longer part of HTML.',
    fix: 'Move the styling into CSS and remove the attribute.',
  },
  'std-duplicate-id': {
    category: 'standards', severity: 'moderate',
    title: 'The same id is used more than once',
    why: 'Labels, skip links and scripts find elements by id. Duplicates make them point at the wrong thing.',
    fix: 'Make every id on the page unique.',
    standards: ['WCAG 2.0 A 4.1.1 (obsolete in 2.2)'],
  },
  'std-inline-handler': {
    category: 'standards', severity: 'minor',
    title: 'Inline event handler (onclick= etc.)',
    why: 'Script mixed into HTML is hard to maintain and blocks a strong Content Security Policy.',
    fix: 'Move the code into a script file and attach it with addEventListener.',
  },
  'std-empty-src': {
    category: 'standards', severity: 'moderate',
    title: 'Empty src or href on a resource',
    why: 'An empty src makes the browser request the page itself again, wasting time and bandwidth.',
    fix: 'Remove the element or give it a real file address.',
  },

  // ---- Browsers & phones ----
  'compat-viewport-missing': {
    category: 'compatibility', severity: 'serious',
    title: 'Not set up for phones (no viewport tag)',
    why: 'Phones show a tiny zoomed-out desktop page. Over half of visitors use phones.',
    fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> and make the layout responsive.',
  },
  'compat-sideways-scroll': {
    category: 'compatibility', severity: 'moderate',
    title: 'Page scrolls sideways on a tablet or small laptop',
    why: 'On a screen this wide, part of the page sticks out past the edge. Visitors with a tablet or a small laptop, and people who zoom in on a bigger screen, have to scroll left and right to see it all.',
    fix: 'Let the element shrink with the screen: use max-width: 100% and relative widths instead of fixed pixel widths, let long words and addresses wrap (overflow-wrap: anywhere), and give wide tables their own scrolling box.',
    standards: [],
  },
  'compat-plugin': {
    category: 'compatibility', severity: 'serious',
    title: 'Uses a browser plugin (Flash, Java, ActiveX)',
    why: 'No modern browser runs plugins. This content is blank for everyone.',
    fix: 'Replace with HTML5 video, images or JavaScript.',
  },
  'compat-mixed-content': {
    category: 'compatibility', severity: 'serious',
    title: 'Secure page loads files over insecure http://',
    why: 'Browsers block or warn about insecure files on https pages, so images, scripts or styles go missing.',
    fix: 'Change the file address to https:// (or a relative path).',
  },
  'compat-ie-only': {
    category: 'compatibility', severity: 'minor',
    title: 'Old Internet Explorer code',
    why: 'X-UA-Compatible tags and IE conditional comments do nothing in today\'s browsers.',
    fix: 'Remove them.',
  },

  // ---- Usability (speed) ----
  'perf-page-heavy': {
    category: 'usability', severity: 'moderate',
    title: 'Page HTML is very large',
    why: 'Over 1 MB of HTML loads slowly on phones and costs visitors data. It often means huge inline scripts or styles.',
    fix: 'Move inline scripts and styles into files, remove unused markup, and split very long pages.',
  },
  'perf-slow-page': {
    category: 'usability', severity: 'moderate',
    title: 'Page is slow to arrive',
    why: 'The page\'s HTML took more than 5 seconds to download, before any picture or script. Many visitors leave a page that takes this long, and search engines rank slow pages lower. (Measured from this computer. A full-site scan asks a slow page a second time and keeps the faster time; check again if it was a busy moment.)',
    fix: 'Look at what the server does to build this page: slow apps or plugins, big product lists, no caching. Ask your host or platform why the page is slow.',
  },
  'perf-render-blocking-script': {
    category: 'usability', severity: 'minor',
    title: 'Scripts block the page from showing',
    why: 'Scripts in the <head> without async or defer stop the page from appearing until they download and run.',
    fix: 'Add defer (or async) to these <script src> tags, or move them to the end of <body>.',
  },
  'perf-images-not-lazy': {
    category: 'usability', severity: 'minor',
    title: 'Many images load before they are needed',
    why: 'Images far down the page all download at once, which slows the first view, especially on phones.',
    fix: 'Add loading="lazy" to images that are below the first screen.',
  },

  // ---- Usability ----
  'use-generic-link-text': {
    category: 'usability', severity: 'moderate',
    title: 'Vague link text ("click here", "read more")',
    why: 'Screen-reader users often list all links. Ten links called "read more" tell them nothing. Search engines also use link text.',
    fix: 'Say where the link goes: "Read more about our pricing" (or add visually hidden text / aria-label that includes the visible words).',
    standards: ['WCAG 2.0 A 2.4.4'], wcagLevel: 'A',
  },
  'use-img-no-size': {
    category: 'usability', severity: 'minor',
    title: 'Image has no width and height',
    why: 'The page jumps around while images load, so people click the wrong thing.',
    fix: 'Add width and height attributes matching the image\'s real size (CSS can still resize it).',
  },
  'use-no-favicon': {
    category: 'usability', severity: 'minor',
    title: 'No site icon (favicon) declared',
    why: 'Browser tabs and bookmarks show a blank icon.',
    fix: 'Add <link rel="icon" href="/favicon.png"> in the <head>.',
  },

  // ---- AI search & agents ----
  'ai-no-structured-data': {
    category: 'ai', severity: 'moderate',
    title: 'No structured data (schema.org) on the page',
    why: 'AI search (ChatGPT, Google AI answers, Perplexity) and shopping agents rely on structured data to know what a page is: a product, its price and stock, your business, opening hours.',
    fix: 'Add a JSON-LD <script type="application/ld+json"> block using schema.org: Organization or LocalBusiness on the home page, Product with offers (price, availability) on product pages, BreadcrumbList on inner pages. Most shop platforms have a setting or app for this.',
  },
  'ai-structured-data-invalid': {
    category: 'ai', severity: 'serious',
    title: 'Structured data is broken',
    why: 'A JSON-LD block that is not valid JSON is ignored completely by search engines and AI tools.',
    fix: 'Fix the JSON (missing commas, quotes or brackets). Check it with Google\'s Rich Results Test or validator.schema.org.',
  },
  'ai-product-no-offer': {
    category: 'ai', severity: 'moderate',
    title: 'Product data has no price or availability',
    why: 'Shopping agents and AI answers cannot recommend a product when they cannot see its price and whether it is in stock.',
    fix: 'Add "offers" to the Product JSON-LD with price, priceCurrency and availability (e.g. https://schema.org/InStock).',
  },
  'ai-js-only-content': {
    category: 'ai', severity: 'serious',
    title: 'Page content only appears after JavaScript runs',
    why: 'Many AI crawlers read the raw HTML and do not run JavaScript. If the text is built by scripts, they see an almost empty page.',
    fix: 'Render the main content on the server (server-side rendering or static generation) so it is in the HTML that is sent.',
  },
  'ai-noai-tag': {
    category: 'ai', severity: 'moderate', kind: 'review',
    title: 'Page asks AI tools not to use it',
    why: 'A robots meta tag with noai, noimageai or nosnippet keeps the page out of AI answers and search snippets. Fine if that is what you want.',
    fix: 'If you want to appear in AI search, remove noai / noimageai / nosnippet from the robots meta tag.',
  },
  'ai-robots-blocks-ai': {
    category: 'ai', severity: 'serious', kind: 'review',
    title: 'robots.txt blocks AI search crawlers',
    why: 'Your robots.txt tells AI crawlers to stay out, so ChatGPT search, Perplexity, Claude and Google AI features cannot read or recommend your site.',
    fix: 'If you want to show up in AI search, remove the Disallow: / lines for these crawlers in robots.txt (on Shopify: edit robots.txt.liquid; on WordPress: your SEO plugin).',
  },
  'ai-no-llms-txt': {
    category: 'ai', severity: 'minor',
    title: 'No llms.txt file',
    why: 'llms.txt is a new, optional file that gives AI tools a short, plain summary of your site and links to its key pages. Few sites have one yet; it is cheap to add.',
    fix: 'Add /llms.txt: a Markdown file with your business name, a one-paragraph summary, and lists of links to your most important pages (see llmstxt.org).',
  },
  'ai-no-sitemap': {
    category: 'ai', severity: 'moderate',
    title: 'No sitemap found',
    why: 'Search engines and AI crawlers use sitemap.xml to find every page. Without it, pages deep in the site can be missed.',
    fix: 'Publish /sitemap.xml (most platforms make one automatically) and add a "Sitemap:" line to robots.txt.',
  },

  // ---- Privacy & security ----
  'priv-http-page': {
    category: 'privacy', severity: 'serious',
    title: 'Page is not secure (http, not https)',
    why: 'Browsers mark the page "Not secure". Anything typed can be read on the way.',
    fix: 'Turn on HTTPS for the whole site and redirect http to https.',
  },
  'priv-insecure-form': {
    category: 'privacy', severity: 'critical',
    title: 'Form sends data over insecure http://',
    why: 'Names, emails and passwords sent this way can be read by anyone on the network.',
    fix: 'Change the form action to an https:// address.',
  },
  'priv-no-consent': {
    category: 'privacy', severity: 'moderate',
    title: 'Tracking with no cookie consent tool',
    why: 'The page loads tracking or advertising scripts, but no cookie consent tool was found. Privacy laws in Europe, the UK and a growing number of US states expect visitors to be told about tracking, and some expect a yes before it starts.',
    fix: 'Add a cookie consent banner (Shopify, WordPress, Squarespace and Wix have built-in or free ones) and set it to hold back tracking until the visitor agrees, or turn on Google Consent Mode. List each tracking service in your privacy policy.',
  },
  'priv-no-optout-link': {
    category: 'privacy', severity: 'minor',
    title: 'No "Do not sell or share" or privacy choices link',
    why: 'The page loads advertising trackers. California and several other US states expect a link where visitors can opt out of the sale or sharing of their data.',
    fix: 'Add a "Do Not Sell or Share My Personal Information" or "Your Privacy Choices" link to the footer. Most consent tools and Shopify’s privacy settings can add it for you.',
  },
  'priv-cookies-before-consent': {
    category: 'privacy', severity: 'moderate',
    title: 'Tracking cookies set before the visitor agrees',
    why: 'The server set tracking or analytics cookies on the very first page load, before a visitor could say yes or no. In Europe, the UK and some US states that needs consent first.',
    fix: 'Set your consent tool or platform privacy settings to hold back these cookies until the visitor agrees.',
  },
  'priv-cookie-flags': {
    category: 'privacy', severity: 'minor',
    title: 'Cookie missing security settings',
    why: 'Cookies without "Secure" can be sent over an unencrypted connection, and cookies without "SameSite" can be sent along with requests from other sites.',
    fix: 'In the server or platform settings, give these cookies the Secure and SameSite=Lax (or Strict) settings. Login and cart cookies should also be HttpOnly.',
  },
  'priv-no-policy-link': {
    category: 'privacy', severity: 'moderate',
    title: 'No privacy policy link found',
    why: 'The page collects data (forms or trackers) but no link to a privacy policy was found.',
    fix: 'Add a "Privacy policy" link, usually in the footer of every page.',
  },
  'priv-requests-email-only': {
    category: 'privacy', severity: 'minor', kind: 'review',
    title: 'Privacy requests: only an email address was found',
    why: 'This privacy page speaks about California privacy rights and gives an email address, but no web form, request link or phone number was found on it. From January 1, 2027, a business that sells only online and is covered by the California privacy law must give an email address and also an online way, such as a web form, to ask to see, correct or delete personal data. Many small businesses are too small for this law to cover them.',
    fix: 'Check if the California privacy law covers your business (ask a lawyer if you are not sure). If it does, add a short web form for privacy requests, link to it from this page, and keep the email address. A business that also has physical stores needs at least two ways to ask, and one of them must be a toll-free phone number.',
    standards: ['California Civil Code 1798.130(a)(1)(A)'],
  },
  'priv-target-blank-opener': {
    category: 'privacy', severity: 'minor',
    title: 'New-tab link to another site without rel="noopener"',
    why: 'In older browsers the other site can control your page ("tab-nabbing").',
    fix: 'Add rel="noopener noreferrer" to links that use target="_blank".',
  },

  // ---- Accessibility: structure and colour ----
  'a11y-table-no-headers': {
    category: 'accessibility', severity: 'moderate',
    title: 'Table has no header cells',
    why: 'Screen readers read a table cell by cell. Without <th> header cells, a blind visitor hears numbers with no idea which row or column they belong to. If the table is only there for layout, it must say so.',
    fix: 'For a data table, make the first row (and/or first column) <th scope="col"> / <th scope="row"> cells. For a table used only to place things on the page, add role="presentation" or rebuild it with CSS.',
    standards: ['WCAG 2.0 A 1.3.1'], wcagLevel: 'A',
  },
  'a11y-css-text': {
    category: 'accessibility', severity: 'moderate',
    title: 'Words added by the style sheet, not the page',
    why: 'Text put on the page with CSS ::before / ::after is skipped by some screen readers, cannot be selected or translated, and disappears when people use their own colours and fonts.',
    fix: 'Put real words in the HTML. Use CSS generated content only for decoration (icons, quote marks), and hide decoration from screen readers.',
    standards: ['WCAG 2.0 A 1.3.1'], wcagLevel: 'A',
  },
  'a11y-link-colour-only': {
    category: 'accessibility', severity: 'serious',
    title: 'Link inside text is shown by colour only',
    why: 'The link has no underline or other mark, so people who cannot tell colours apart cannot find it. Colour alone is allowed only when the link colour has 3:1 contrast with the text around it AND an underline or similar appears on hover and keyboard focus.',
    fix: 'Underline links that sit inside sentences (text-decoration: underline). Or make the link colour 3:1 against the nearby text and add an underline on :hover and :focus.',
    standards: ['WCAG 2.0 A 1.4.1', 'WCAG technique G183'], wcagLevel: 'A', commonlyCited: true,
  },
  'a11y-label-not-in-name': {
    category: 'accessibility', severity: 'serious',
    title: 'The words people see are not in the name assistive tech reads out',
    why: 'People who use speech to control a computer say the words they see ("click Cart"). Here the name read out is different: part of the visible text is hidden from assistive tech, or other words take its place. The command does not work, and screen reader users hear something other than what is shown.',
    fix: 'Make the name start with the visible words, in the same order. Do not hide visible words with aria-hidden, and do not swap them for other words in hidden text. Extra words after the visible ones are fine ("Cart, 3 items").',
    standards: ['WCAG 2.1 A 2.5.3'], wcagLevel: 'A',
  },
  'a11y-same-link-different-place': {
    category: 'accessibility', severity: 'serious',
    title: 'Links that look the same go to different places',
    why: 'Two or more links have the same words and the same text around them, but go to different pages. Screen reader users often list the links of a page, and nothing tells them which one is which.',
    fix: 'Give each link words that say where it goes (add the colour, size or other difference), or add visually hidden text that tells them apart. If they should go to the same page, point them to it.',
    standards: ['WCAG 2.0 A 2.4.4', 'WCAG failure F63'], wcagLevel: 'A',
  },

  // ---- Accessibility: phone screens, zoom, spacing, motion, embedded parts ----
  'a11y-reflow': {
    category: 'accessibility', severity: 'serious',
    title: 'Page scrolls sideways on a phone or when zoomed in',
    why: 'On a screen 320px wide (a small phone, or a desktop browser zoomed to 400%) part of the page sticks out past the edge. People with low vision who zoom in have to scroll left and right to read every line.',
    fix: 'Let the element shrink with the screen: use max-width: 100% and relative widths instead of fixed pixel widths, let long words and addresses wrap (overflow-wrap: anywhere), and give wide tables their own scrolling box.',
    standards: ['WCAG 2.1 AA 1.4.10'], wcagLevel: 'AA',
  },
  'a11y-text-spacing': {
    category: 'accessibility', severity: 'moderate',
    title: 'Text is cut off when people widen its spacing',
    why: 'People with dyslexia or low vision set wider line, letter and word spacing in their browser. Here the text then no longer fits its box and part of it is hidden.',
    fix: 'Do not give boxes that hold text a fixed height with hidden overflow. Use min-height (or no height) so the box grows with its text, and avoid white-space: nowrap on text people need to read.',
    standards: ['WCAG 2.1 AA 1.4.12'], wcagLevel: 'AA',
  },
  'a11y-motion-no-pause': {
    category: 'accessibility', severity: 'moderate',
    title: 'Moving content cannot be paused',
    why: 'Something on the page keeps moving by itself (a video, a slide show or an animation) and there is no way to stop it. Movement that never stops makes reading hard or impossible for people with attention or vestibular disabilities.',
    fix: 'Add a visible pause or stop button, or stop the movement within 5 seconds. For a video, add the controls attribute. For animations, also switch them off inside @media (prefers-reduced-motion: reduce).',
    standards: ['WCAG 2.0 A 2.2.2'], wcagLevel: 'A',
  },
  'a11y-embedded-media': {
    category: 'accessibility', severity: 'moderate', kind: 'review',
    title: 'Video or audio from another service: check captions and transcript',
    why: 'The player is loaded from another website, so the scan cannot see inside it. Videos need captions and audio needs a written transcript, or deaf visitors get nothing. Missing captions are often named in ADA complaints.',
    fix: 'Open each video and switch captions on to check they exist and are correct (automatic captions need editing). For audio, put a transcript on the page or link to one next to the player.',
    standards: ['WCAG 2.0 A 1.2.2', 'WCAG 2.0 A 1.2.1'], wcagLevel: 'A',
  },
  'a11y-frame-not-checked': {
    category: 'accessibility', severity: 'minor', kind: 'review',
    title: 'Part of the page comes from another website: check it by hand',
    why: 'A booking form, map, chat box or other tool from another company sits inside the page. Your visitors use it as part of your site, and you answer for it. In a site scan each tool is opened and checked: what is found is listed with your other problems, marked "In the tool from ...", and counts in your score. A tool that builds itself with scripts only works at its own address, so the desktop app opens it there, in a window you do not see (the browser preview cannot). Each note below says what was done. A tool is checked on its own, not as it sits in your page, and a scan never finds everything.',
    fix: 'Try each embedded tool with the keyboard only and with a screen reader. If it fails, send the company the ready-made email from this report, ask for its accessibility statement (often called a VPAT), switch to a tool that passes, or offer the same thing another way (a phone number, a plain form).',
    standards: ['WCAG 2.0 A 4.1.2'],
  },

  // ---- Browsers & phones: CSS support ----
  'compat-css-feature': {
    category: 'compatibility', severity: 'minor',
    title: 'Style uses a feature some browsers do not support',
    why: 'Older iPhones, iPads and some other browsers ignore the style, so that part of the page looks different or breaks there.',
    fix: 'Add the browser-prefixed version next to it (e.g. -webkit-backdrop-filter before backdrop-filter), or give a simple fallback style first.',
  },

  // ---- Code standards: HTML ----
  'std-link-as-not-preload': {
    category: 'standards', severity: 'minor',
    title: '"as" attribute on a <link> that is not a preload',
    why: 'The HTML rules allow as="..." only on <link rel="preload"> or rel="modulepreload". Elsewhere browsers ignore it, and validators report an error.',
    fix: 'Remove the as attribute, or change rel to "preload" if the file really should load early. Often a plugin or theme setting adds it.',
    standards: ['HTML standard'],
  },
  'std-meta-http-equiv-invalid': {
    category: 'standards', severity: 'minor',
    title: '<meta http-equiv> with a value HTML does not define',
    why: 'Only a few http-equiv values are part of HTML (content-type, content-language, default-style, refresh, x-ua-compatible, content-security-policy). Others are ignored by some browsers and flagged by validators.',
    fix: 'Remove the tag, or send the setting as a real HTTP header from the server instead.',
    standards: ['HTML standard'],
  },
  'std-script-type-invalid': {
    category: 'standards', severity: 'minor',
    title: 'Script type is not a valid type',
    why: 'A <script type="..."> must be a MIME type (like application/json), "module", "importmap" or "speculationrules". Anything else is not valid HTML.',
    fix: 'Use a correct type, or leave type out for normal JavaScript.',
    standards: ['HTML standard'],
  },
  'std-script-charset': {
    category: 'standards', severity: 'minor',
    title: 'charset on a script that has no src',
    why: 'HTML only allows charset on a <script> that loads a file (src), and then only as "utf-8". On an inline script, or with any other value, it is invalid and ignored.',
    fix: 'Remove the charset attribute from the script. Often a plugin or tag manager adds it.',
    standards: ['HTML standard'],
  },
  'std-attr-not-allowed': {
    category: 'standards', severity: 'minor',
    title: 'Form field has an attribute that does not work with its type',
    why: 'For example maxlength only works on text-type fields. On a number field browsers ignore it, so the limit you expect is not there.',
    fix: 'Remove the attribute, or use the right one for the type (e.g. max="99" on a number field instead of maxlength).',
    standards: ['HTML standard'],
  },
  'std-style-in-body': {
    category: 'standards', severity: 'minor',
    title: '<style> block inside the page body (an HTML error)',
    why: 'HTML allows <style> only in the <head>. In the body it is not valid HTML, so HTML validators report it as an error. It can also make the page flash or change look while loading.',
    fix: 'Move the styles into the <head> or into the site\'s style sheet. Widgets and plugins often add these; check their settings.',
    standards: ['HTML standard'],
  },
  'std-html-stray-end-tag': {
    category: 'standards', severity: 'minor',
    title: 'End tag with nothing open to close',
    why: 'An end tag like </div> or </h2> has no matching start tag open at that point. Browsers skip it (a stray </p> even adds an empty paragraph), so the page is built differently from how the code reads. Often a start tag was deleted or a template part is closed twice.',
    fix: 'Remove the extra end tag, or add the start tag it belongs to. The line number shows where it is.',
    standards: ['HTML standard'],
  },
  'std-html-unclosed-element': {
    category: 'standards', severity: 'minor',
    title: 'Element still open when the element around it ends',
    why: 'An element was started but never closed before its parent ended (or before a new block cut off the paragraph it was in). The browser closes it by guessing, so styles and layout can spill into the wrong place.',
    fix: 'Add the missing end tag in the right place (for example </span> before </div>).',
    standards: ['HTML standard'],
  },
  'std-html-char-ref': {
    category: 'standards', severity: 'minor',
    title: 'Character code written wrong (& without ;)',
    why: 'Codes like &amp;, &nbsp; and &copy; must end with a semicolon. Without it the browser has to guess, and a plain & before letters can turn into a different character than you meant.',
    fix: 'End the code with ; (&nbsp; not &nbsp). Write a plain & in text or addresses as &amp;.',
    standards: ['HTML standard'],
  },
  'std-html-syntax': {
    category: 'standards', severity: 'minor',
    title: 'Tag or comment written in a way browsers have to guess at',
    why: 'For example the same attribute twice on one tag (the second one is thrown away), two attributes with no space between them, <div/> (the / is ignored, so the div stays open), or a comment that is not closed the right way. Browsers repair these by guessing.',
    fix: 'Fix the tag or comment at the line shown, as the note says.',
    standards: ['HTML standard'],
  },
  'std-html-heading-in-heading': {
    category: 'standards', severity: 'minor',
    title: 'Heading inside another heading',
    why: 'A heading may only hold text and inline elements, never another heading. Browsers end the first heading early or nest them, and screen readers announce a muddled outline.',
    fix: 'Make them two headings one after the other, or turn the inner one into a <span> styled to look the way you want.',
    standards: ['HTML standard'],
  },
  'std-html-block-in-phrasing': {
    category: 'standards', severity: 'minor',
    title: 'Block (like a <div>) inside an element that only takes text',
    why: 'Headings, paragraphs, <span>, <label>, <button> and similar elements may only hold text and inline elements. A <div>, list or table inside them is not valid HTML. Browsers mostly show it anyway, but it can break layout and how screen readers read it.',
    fix: 'Use a <span> instead of the <div> (style it with display: block if needed), or move the block outside.',
    standards: ['HTML standard'],
  },
  'std-attr-unknown': {
    category: 'standards', severity: 'minor',
    title: 'Attribute that HTML does not have on this element',
    why: 'HTML lists which attributes each element takes. A <script>, <link> or <meta> with another attribute is not valid HTML, and browsers ignore it. Your own data can go in a data-... attribute instead.',
    fix: 'Remove the attribute, or rename it to start with data- (for example data-version). Often an app or plugin adds it.',
    standards: ['HTML standard'],
  },
  'std-script-defer-inline': {
    category: 'standards', severity: 'minor',
    title: 'defer or async on a script where it does nothing',
    why: 'defer and async only change scripts that load a file (src). On a script written in the page, defer does nothing, so the script runs right away and not later as expected. On a module script defer is not allowed: modules already wait.',
    fix: 'Remove defer (or async) from scripts with no src, and defer from type="module" scripts. If the code must wait for the page, move it into a file, or run it on DOMContentLoaded.',
    standards: ['HTML standard'],
  },
  'std-attr-disabled-not-control': {
    category: 'standards', severity: 'minor',
    title: 'disabled on an element that is not a form control',
    why: 'Only buttons, form fields, fieldsets, options and links to style sheets can be disabled. On a <div> or <span> (even one with role="button") the disabled attribute does nothing: it can still be clicked and screen readers do not say it is unavailable.',
    fix: 'Use a real <button disabled>, or add aria-disabled="true" and make the code ignore clicks and keys on it.',
    standards: ['HTML standard', 'WAI-ARIA'],
  },
  'std-td-scope': {
    category: 'standards', severity: 'minor',
    title: 'scope on a normal table cell (<td>)',
    why: 'scope tells screen readers which cells a header cell is for. It belongs on <th>. On <td> it is an old attribute that HTML no longer has, and screen readers may ignore it.',
    fix: 'Make the cell a header cell: change <td scope="row"> to <th scope="row">.',
    standards: ['HTML standard'],
  },
  'std-hidden-autocomplete': {
    category: 'standards', severity: 'minor',
    title: 'autocomplete="on" or "off" on a hidden field',
    why: 'A hidden field is never filled in by the visitor, so autocomplete="off" (or "on") means nothing there and is not valid HTML.',
    fix: 'Remove the autocomplete attribute from the hidden field.',
    standards: ['HTML standard'],
  },
  'std-media-invalid': {
    category: 'standards', severity: 'moderate',
    title: 'media attribute that is not a valid media query',
    why: 'A style sheet or picture source with a media value the browser cannot read is treated as "never": those styles or pictures are never used.',
    fix: 'Write a valid media query (for example "screen and (min-width: 750px)"), or remove the media attribute.',
    standards: ['HTML standard', 'CSS standard'],
  },
  'std-meta-empty': {
    category: 'standards', severity: 'minor',
    title: '<meta> tag that says nothing',
    why: 'A <meta> tag must have name, http-equiv, charset, itemprop (or property, for social media tags). One with only an id or data attributes is not valid HTML and does nothing.',
    fix: 'Remove the tag. If a script reads data from it, put that data on another element (for example a <script type="application/json">).',
    standards: ['HTML standard'],
  },
  'std-role-redundant': {
    category: 'standards', severity: 'minor', kind: 'review',
    title: 'role that repeats what the element already is',
    why: 'Some elements already have a role: a <ul> is a list, a <nav> is navigation, a <button> is a button. The ARIA in HTML rules say not to set the same role again: it adds nothing and clutters the code.',
    fix: 'Remove the role attribute. (role="list" on a list whose bullets were removed with CSS is not reported: some Safari versions otherwise stop reading it as a list.)',
    standards: ['ARIA in HTML'],
  },
  'std-article-no-heading': {
    category: 'standards', severity: 'minor', kind: 'review',
    title: '<article> with no heading inside',
    why: 'An <article> is a piece that stands on its own (a post, a product card, a comment). The HTML standard says each one should have a heading, so screen-reader users hear what it is when they jump to it.',
    fix: 'Add a heading (h2, h3...) inside the article that names it. If it is not a stand-alone piece, use a <div> or <section> instead.',
    standards: ['HTML standard'],
  },
  'std-select-many-selected': {
    category: 'standards', severity: 'minor',
    title: 'Drop-down list has more than one option pre-selected',
    why: 'A drop-down that allows only one choice cannot have two pre-selected options. Browsers pick one and ignore the rest, so the shown default may be wrong.',
    fix: 'Keep selected on one option only, or add the multiple attribute if several choices are allowed.',
    standards: ['HTML standard'],
  },

  // ---- Code standards: CSS ----
  'std-css-parse-error': {
    category: 'standards', severity: 'minor',
    title: 'Style sheet has a syntax error',
    why: 'A missing brace, colon or quote makes browsers skip the broken part, and sometimes the rules after it too.',
    fix: 'Open the style sheet at the line shown and fix the typo.',
    standards: ['CSS standard'],
  },
  'std-css-charset-misplaced': {
    category: 'standards', severity: 'minor',
    title: '@charset in the wrong place',
    why: '@charset only works as the very first thing in a separate .css file. Inside a <style> block or further down a file it is ignored and is not valid.',
    fix: 'Remove the @charset line (the page\'s own charset applies), or move it to the first line of the .css file.',
    standards: ['CSS standard'],
  },
  'std-css-invalid-selector': {
    category: 'standards', severity: 'minor',
    title: 'Style rule with a broken selector',
    why: 'If a selector has a mistake, the browser throws away the whole rule, so those styles never apply.',
    fix: 'Fix the selector at the line shown. If it lists several selectors, one bad one breaks them all; split them up.',
    standards: ['CSS standard'],
  },
  'std-css-invalid-value': {
    category: 'standards', severity: 'minor',
    title: 'Style has a value the browser does not accept',
    why: 'A wrong value (a typo, missing quotes, a missing part, a number where a word is needed) makes the browser ignore that line of style.',
    fix: 'Fix the value at the line shown, or remove the line if it does nothing.',
    standards: ['CSS standard'],
  },
  'std-css-unknown-property': {
    category: 'standards', severity: 'minor',
    title: 'Style uses a property that does not exist',
    why: 'Browsers ignore properties they do not know. It is often a typo or an old hack.',
    fix: 'Fix the spelling, or remove the line.',
    standards: ['CSS standard'],
  },
  'std-css-vendor-prefix': {
    category: 'standards', severity: 'minor', kind: 'review',
    title: 'Browser-prefixed styles (-webkit-, -moz-, -ms-)',
    why: 'Styles and @rules that start with -webkit-, -moz- or -ms- were made for old browsers. Each one is listed, and says whether the standard version is next to it. Without the standard version, newer browsers may skip the style. With it, the prefixed line is only for old browsers and can often go.',
    fix: 'Where the standard version is missing, add it after the prefixed one (e.g. user-select after -webkit-user-select). Where it is there, remove the prefixed line once you no longer need the old browsers.',
    standards: ['CSS standard'],
  },
  'std-css-other-company': {
    category: 'standards', severity: 'minor',
    title: 'Code mistakes in a style file from another company',
    why: 'This style file is loaded from another website (a font service, a booking tool, a code library), so it is not your code. A mistake makes browsers skip that bit of style. It still counts in your score: your visitors get it as part of your site.',
    fix: 'Do not edit the file. If you picked the version, move to the newest one. Or tell the company: the report has a ready-made email for each one. If they do not fix it, think about another tool. If the file is really yours (some site builders keep your own style files on another address), fix it there.',
    standards: ['CSS standard'],
  },

  // ---- Usability / readability ----
  'use-underline-not-link': {
    category: 'usability', severity: 'minor',
    title: 'Underlined text that is not a link',
    why: 'On the web, underline means "link". Visitors click underlined words and think the link is broken when nothing happens.',
    fix: 'Use bold or italic for emphasis instead of underline (replace <u> with <strong> or <em>).',
  },
  'use-no-search': {
    category: 'usability', severity: 'minor',
    title: 'No search box on the page',
    why: 'Many visitors look for a search box first. Without one, people who cannot find a page in the menu leave.',
    fix: 'Add a site search box to the header (most site builders and WordPress themes have a search block or widget).',
  },
  'use-select-no-groups': {
    category: 'usability', severity: 'minor', kind: 'review',
    title: 'Long drop-down list with no groups',
    why: 'With more than 10 choices in one long list, people have to read every line to find theirs. Groups with headings (or a search box) make long lists quicker to use.',
    fix: 'Put the options into groups with <optgroup label="...">, sort them in an order people expect, or use a search box or radio buttons instead.',
  },
  'use-single-radio': {
    category: 'usability', severity: 'minor',
    title: 'A choice with only one option (a single radio button)',
    why: 'Radio buttons are for picking one of several. A group with only one radio button cannot be unticked once ticked, and gives no choice at all, which confuses people (a colour picker on a product with one colour, for example).',
    fix: 'Show the only option as plain text, or use a checkbox if it is a yes / no question. If more options can appear, give them the same name.',
  },
  'use-link-text-length': {
    category: 'usability', severity: 'minor',
    title: 'Link text that is very short or very long',
    why: 'Link text under 3 characters (">", "Go") is hard to hit and says little about where it goes. Link text over 100 characters is hard to scan, and screen readers read all of it every time.',
    fix: 'Give short links a few clear words (or an aria-label if it is an icon). Shorten long link text to the key words, and put the rest next to the link as normal text.',
  },
  'use-short-select': {
    category: 'usability', severity: 'minor', kind: 'review',
    title: 'Drop-down list with only a few choices',
    why: 'With six or fewer options, radio buttons are faster: people see every choice at once, with one click instead of two.',
    fix: 'Consider radio buttons for short lists. Keep the drop-down if space is tight.',
  },
  'use-small-body-text': {
    category: 'usability', severity: 'minor',
    title: 'Body text smaller than 16px (12pt)',
    why: 'Paragraph text below 16px is harder to read, especially on phones and for older visitors.',
    fix: 'Set paragraph text to at least 16px (1rem) in the theme or block settings.',
  },
  'use-long-bold': {
    category: 'usability', severity: 'minor',
    title: 'Long stretch of bold text',
    why: 'Bold works for a few words. A whole bold sentence is slower to read and the emphasis stops standing out.',
    fix: 'Bold only the key words, or turn the sentence into a short heading or a highlighted note.',
  },
  'use-long-italic': {
    category: 'usability', severity: 'minor',
    title: 'Long stretch of italic text',
    why: 'Italic letters are harder to read in long runs, especially for people with dyslexia or low vision.',
    fix: 'Keep italic for a few words. Use normal text for whole sentences.',
  },
  'use-spelling': {
    category: 'usability', severity: 'minor',
    title: 'Possible spelling mistakes',
    why: 'Typos make a business look careless, and misspelled words are harder for screen readers and translation tools. Names and trade words can be flagged too.',
    fix: 'Fix real typos. Add names and trade words that are right to the site’s word list (Scan options, Spelling), and they will not be flagged again.',
  },

  // ---- keyboard test (run on a few pages of each layout)
  'kb-not-reachable': {
    category: 'accessibility', severity: 'serious',
    title: 'Control the keyboard cannot reach',
    why: 'This element works like a button or link, but the Tab key skips it. People who cannot use a mouse (many blind, low-vision and motor-impaired visitors) can never use it.',
    fix: 'Use a real <button> or <a href> for it. If that is not possible, add tabindex="0" and make Enter and Space do the same as a click.',
    standards: ['WCAG 2.0 A 2.1.1'], wcagLevel: 'A', commonlyCited: true,
  },
  'kb-pointer-only': {
    category: 'accessibility', severity: 'serious', kind: 'review',
    title: 'Looks clickable, but the keyboard cannot reach it',
    why: 'The mouse pointer turns into a hand here, so it probably does something when clicked. The Tab key never reaches it, so keyboard users cannot do the same thing.',
    fix: 'Check what clicking it does. If it does something, make it a real <button> or <a href> (or wrap it in one). If it does nothing, remove cursor: pointer.',
    standards: ['WCAG 2.0 A 2.1.1'], wcagLevel: 'A',
  },
  'kb-hidden-focus': {
    category: 'accessibility', severity: 'serious',
    title: 'Keyboard focus goes to something you cannot see',
    why: 'The Tab key stops on links or controls that are hidden (a closed menu, an off-screen panel). Keyboard users press Tab and focus disappears; they lose their place and must press Tab many times to get past.',
    fix: 'First press Tab on the real page to see it: the scan works out the Tab order without pressing keys. When a menu or panel is closed, take it out of the Tab order too: display: none, visibility: hidden, the hidden or inert attribute. If it is meant to appear on focus (a "skip to content" link), make sure it moves into view on :focus.',
    standards: ['WCAG 2.0 A 2.4.3', 'WCAG 2.0 AA 2.4.7'], wcagLevel: 'AA', commonlyCited: true,
  },
  'kb-hover-menu': {
    category: 'accessibility', severity: 'serious',
    title: 'Sub-menu opens only with a mouse',
    why: 'This menu opens when the mouse hovers over it. Keyboard users cannot open it, so they cannot reach the pages inside it.',
    fix: 'Open the sub-menu on keyboard focus too (CSS :focus-within), or add a button next to the menu item that opens and closes it, with aria-expanded.',
    standards: ['WCAG 2.0 A 2.1.1'], wcagLevel: 'A', commonlyCited: true,
  },
  'kb-skip-broken': {
    category: 'accessibility', severity: 'moderate',
    title: '"Skip to content" link goes nowhere',
    why: 'A skip link lets keyboard and screen reader users jump past the menu. This one points to a place that is not on the page, so it does nothing.',
    fix: 'Give the main content area the id the link points to (for example <main id="content">), or change the link to the id that is there.',
    standards: ['WCAG 2.0 A 2.4.1'], wcagLevel: 'A',
  },
  'kb-order-jump': {
    category: 'accessibility', severity: 'moderate', kind: 'review',
    title: 'Tab order jumps back up the page',
    why: 'Pressing Tab should move through the page in the order you read it. Here focus jumps far back up the page, which is confusing, especially for people who zoom in and only see part of the screen.',
    fix: 'Make the order in the HTML match the order on screen. Avoid tabindex values above 0, and CSS that moves things far from their place in the HTML (order, absolute positions).',
    standards: ['WCAG 2.0 A 2.4.3'], wcagLevel: 'A',
  },
  'kb-tab-takeover': {
    category: 'accessibility', severity: 'serious', kind: 'review',
    title: 'The page takes over the Tab key',
    why: 'The page\'s own code cancels the Tab key here. If it does not move focus on correctly, keyboard users get stuck (a keyboard trap).',
    fix: 'Press Tab and Shift+Tab through this part of the page by hand. Make sure focus always moves on and never gets stuck. Only pop-up dialogs should keep focus inside, and Esc must close them.',
    standards: ['WCAG 2.0 A 2.1.2'], wcagLevel: 'A',
  },
};
