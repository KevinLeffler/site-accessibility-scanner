// Where each check lands in the WCAG 3 working draft (github.com/w3c/wcag3).
// WCAG 3 is still a draft: courts and the US DOJ point at WCAG 2.1 / 2.2 AA
// today, so this is shown as extra guidance only. Names are "Guideline: requirement".

const IMG = 'Image alternatives: image alternatives available';
const NAMES = 'Control information: interactive element names available';
const ROLES = 'Control information: roles, values, states, properties available';
const STRUCT = 'Structure: relationships detectable';
const HEAD = 'Structure: heading structure available';
const SECTIONS = 'Structure: sections labeled';
const CONTRAST = 'Text appearance: text contrast sufficient (minimum)';
const KEYBOARD = 'Keyboard interface input: keyboard accessible';
const FOCUS = 'Navigating content: focus relevant';
const LANG = 'Text to speech: human language detectable';
const REFLOW = 'Adjustable viewport: layout reflow supported';
const CAPTIONS = 'Captions: captions available (prerecorded)';
const TIME = 'Adequate time: no unnecessary time limits';

export const WCAG3: Record<string, string> = {
  'image-alt': IMG,
  'input-image-alt': IMG,
  'role-img-alt': IMG,
  'svg-img-alt': IMG,
  'area-alt': IMG,
  'object-alt': IMG,
  'image-redundant-alt': 'Image alternatives: image alternatives equivalent',
  'seo-img-alt-filename': 'Image alternatives: image alternatives equivalent',
  'label': NAMES,
  'select-name': NAMES,
  'button-name': NAMES,
  'link-name': NAMES,
  'input-button-name': NAMES,
  'aria-command-name': NAMES,
  'aria-input-field-name': NAMES,
  'aria-toggle-field-name': NAMES,
  'frame-title': NAMES,
  'label-content-name-mismatch': 'Control information: label included in programmatic name',
  'a11y-label-not-in-name': 'Control information: label included in programmatic name',
  'a11y-placeholder-only-label': NAMES,
  'a11y-autocomplete-missing': 'Control information: input constraints used',
  'autocomplete-valid': 'Control information: input constraints used',
  'aria-allowed-attr': ROLES,
  'aria-required-attr': ROLES,
  'aria-valid-attr-value': ROLES,
  'aria-valid-attr': ROLES,
  'aria-roles': ROLES,
  'aria-allowed-role': ROLES,
  'aria-required-children': ROLES,
  'aria-required-parent': ROLES,
  'nested-interactive': ROLES,
  'color-contrast': CONTRAST,
  'color-contrast-enhanced': 'Text appearance: text contrast sufficient (enhanced)',
  'link-in-text-block': 'Control information: interactive elements distinguishable',
  'a11y-small-text': 'Text appearance: text style readable (minimum)',
  'html-has-lang': LANG,
  'html-lang-valid': LANG,
  'valid-lang': LANG,
  'heading-order': HEAD,
  'empty-heading': HEAD,
  'page-has-heading-one': HEAD,
  'list': STRUCT,
  'listitem': STRUCT,
  'definition-list': STRUCT,
  'dlitem': STRUCT,
  'td-headers-attr': STRUCT,
  'th-has-data-cells': STRUCT,
  'region': SECTIONS,
  'landmark-one-main': SECTIONS,
  'landmark-unique': SECTIONS,
  'bypass': 'Structure: blocks of content available (minimum)',
  'scrollable-region-focusable': KEYBOARD,
  'aria-hidden-focus': FOCUS,
  'tabindex': 'Navigating content: focus order meaningful',
  'meta-viewport': REFLOW,
  'compat-viewport-missing': REFLOW,
  'video-caption': CAPTIONS,
  'no-autoplay-audio': 'Media control: audio control',
  'meta-refresh': TIME,
  'a11y-meta-refresh': TIME,
  'target-size': 'Pointer input: simple pointer input available',
  'use-generic-link-text': 'Clear language: no unnecessary words (link purpose)',
  'a11y-same-link-different-place': 'Clear language: no unnecessary words (link purpose)',
  'a11y-new-window-unwarned': 'Content changes: change of user agent notified',
  'document-title': 'User orientation: page or view titled',
  'a11y-focus-not-visible': 'Keyboard focus appearance: default focus indicator used',
  'wcag3-tight-lines': 'Text appearance: blocks of text readable (minimum)',
  'wcag3-long-lines': 'Text appearance: blocks of text readable (minimum)',
  'wcag3-justified-text': 'Text appearance: blocks of text readable (minimum)',
  'wcag3-all-caps': 'Text appearance: text style readable (minimum)',
  'wcag3-no-headings': 'Structure: heading structure available',
};

export function wcag3For(rule: string): string | undefined {
  const g = WCAG3[rule];
  return g ? `WCAG 3 draft: ${g}` : undefined;
}
