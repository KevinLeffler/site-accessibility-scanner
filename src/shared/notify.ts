// Text for the report email and the chat (Slack / Teams / Discord) message.
import type { Report } from './types';
import { SEVERITY_INFO } from './types';
import { groupProblems, noPagesReason, NO_SCORE, overallScore, scoreCategories, siteName } from './report';
import { agentPrompt } from './markdown';
import { DISCLAIMER } from './disclaimer';

export interface Change {
  prevScore: number;
  fixed: number;
  added: number;
}

export function compareReports(now: Report, before: Report | null): Change | null {
  // A scan that checked no pages has no score: comparing with it would invent a rise or a drop.
  if (!before || !before.pages.some((p) => !p.error) || !now.pages.some((p) => !p.error)) return null;
  const a = new Set(groupProblems(before).filter((p) => p.kind === 'violation').map((p) => p.key));
  const b = new Set(groupProblems(now).filter((p) => p.kind === 'violation').map((p) => p.key));
  return {
    prevScore: overallScore(scoreCategories(before, groupProblems(before))),
    fixed: [...a].filter((k) => !b.has(k)).length,
    added: [...b].filter((k) => !a.has(k)).length,
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function notifyContent(report: Report, change: Change | null) {
  const problems = groupProblems(report);
  const scores = scoreCategories(report, problems);
  const score = overallScore(scores);
  const fixes = problems.filter((p) => p.kind === 'violation');
  const site = siteName(report);
  const pages = report.pages.filter((p) => !p.error).length;
  const count = (s: keyof typeof SEVERITY_INFO) => fixes.filter((p) => p.severity === s).reduce((n, p) => n + p.elements.length, 0);
  // Nothing was checked: the message must not read as a clean result.
  if (!pages) {
    const why = noPagesReason(report);
    const text = `Site Accessibility Scanner: ${site}\nNo pages could be checked, so there is no score.\n${why}\nAddress: ${report.source.target}\nThis is not a clean result: nothing on the site was looked at.`;
    return {
      subject: `Accessibility scan: ${site} could not be checked`,
      text,
      html: `<!doctype html><html lang="en"><body style="font-family:Segoe UI,Arial,sans-serif;color:#111827;max-width:640px">
<h1 style="font-size:20px">Accessibility scan: ${esc(site)} could not be checked</h1>
<p style="font-size:16px"><b style="color:#dc2626">No pages could be checked, so there is no score.</b></p>
<p>${esc(why)}</p>
<p>Address: ${esc(report.source.target)}</p>
<p>This is not a clean result: nothing on the site was looked at. Check the address opens in a browser, then scan again.</p>
</body></html>`,
      chat: text,
      score: NO_SCORE,
    };
  }
  const lines = [
    `Site Accessibility Scanner: ${site}`,
    `Score ${score}/100 | ${pages} pages | ${fixes.length} problem types`,
    `Critical: ${count('critical')} | High: ${count('serious')} | Medium: ${count('moderate')} | Low: ${count('minor')} (distinct elements)`,
    change ? `Since last scan: score ${change.prevScore} -> ${score}, ${change.fixed} problem types gone, ${change.added} new` : '',
  ].filter(Boolean);
  const top = fixes.slice(0, 10);
  const color = score >= 90 ? '#16a34a' : score >= 65 ? '#b45309' : '#dc2626';
  const html = `<!doctype html><html lang="en"><body style="font-family:Segoe UI,Arial,sans-serif;color:#111827;max-width:640px">
<h1 style="font-size:20px">Accessibility report: ${esc(site)}</h1>
<p style="font-size:16px">Score <b style="color:${color};font-size:22px">${score}/100</b> across ${pages} pages.</p>
${change ? `<p>Since the last scan: score ${change.prevScore} to ${score}. <b>${change.fixed}</b> problem types gone, <b>${change.added}</b> new.</p>` : ''}
<table style="border-collapse:collapse;font-size:14px"><thead><tr><th style="text-align:left;padding:6px 10px">Area</th><th style="text-align:right;padding:6px 10px">Score</th><th style="text-align:right;padding:6px 10px">Problem types</th></tr></thead><tbody>
${scores.filter((s) => s.enabled).map((s) => `<tr><td style="padding:6px 10px;border-top:1px solid #e5e7eb">${esc(s.label)}</td><td style="padding:6px 10px;border-top:1px solid #e5e7eb;text-align:right"><b>${s.score}</b> (${s.grade})</td><td style="padding:6px 10px;border-top:1px solid #e5e7eb;text-align:right">${s.problems}</td></tr>`).join('')}
</tbody></table>
<h2 style="font-size:16px;margin-top:20px">Top problems</h2>
<ol>${top.map((p) => `<li><b>[${SEVERITY_INFO[p.severity].label}]</b> ${esc(p.title)} <span style="color:#6b7280">(${p.elements.length} element${p.elements.length === 1 ? '' : 's'} on ${p.pages.length} page${p.pages.length === 1 ? '' : 's'})</span></li>`).join('') || '<li>No automatic failures found.</li>'}</ol>
<p><b>To fix:</b> save the attached ACCESSIBILITY-FIXES.md in your website's project folder and give your AI coding agent this prompt:</p>
<pre style="white-space:pre-wrap;background:#f3f4f6;padding:10px;border-radius:6px;font-size:13px">${esc(agentPrompt(report))}</pre>
<p style="color:#6b7280;font-size:12px">Open the attached report file in Site Accessibility Scanner (Open report) for the full report. </p>
<p style="color:#6b7280;font-size:12px"><b>No guarantee.</b> ${esc(DISCLAIMER)}</p>
</body></html>`;
  return {
    subject: `Accessibility scan: ${site} scored ${score}/100 (${fixes.length} problem types)`,
    text: lines.join('\n') + '\n\n' + agentPrompt(report),
    html,
    chat: lines.join('\n') + (top.length ? '\nTop: ' + top.slice(0, 3).map((p) => p.title).join('; ') : ''),
    score,
  };
}
