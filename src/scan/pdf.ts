// A small, forgiving PDF reader: it only answers four yes/no questions about a file.
// No PDF library. Public format reference: ISO 32000 (the PDF specification).
// It is a heuristic: it searches the file's text for the few names it needs, and opens
// the compressed "object streams" where modern PDFs keep those names.

export interface PdfFacts { tagged: boolean; lang: boolean; title: boolean; text: boolean; encrypted: boolean }

const MAX_OBJSTM = 400;
const MAX_INFLATED = 40 * 1024 * 1024;

/** Inflates zlib data; null if it is damaged or would pass the byte budget. */
async function inflate(data: Uint8Array, budget: number): Promise<string | null> {
  try {
    const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const dec = new TextDecoder('latin1');
    let out = '';
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > budget) { void reader.cancel().catch(() => {}); return null; }
      out += dec.decode(value, { stream: true });
    }
    return out;
  } catch {
    return null;
  }
}

/** null = not a PDF, or it could not be read. */
export async function inspectPdf(bytes: Uint8Array): Promise<PdfFacts | null> {
  try {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    if (!head.includes('%PDF-')) return null;
    const raw = new TextDecoder('latin1').decode(bytes); // one character per byte
    // Encryption hides everything else, so there is nothing more to ask.
    if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(raw) || /\/Encrypt\s*<</.test(raw))
      return { tagged: false, lang: false, title: false, text: false, encrypted: true };
    let all = raw;
    let budget = MAX_INFLATED;
    let streams = 0;
    // If any object stream cannot be read, part of the file is unseen. Then the honest answer
    // is "could not be read" (null), never "has no tags" or "has no text".
    for (const m of raw.matchAll(/\/Type\s*\/ObjStm\b/g)) {
      if (streams >= MAX_OBJSTM || budget <= 0) return null;
      streams++;
      const objAt = raw.lastIndexOf('obj', m.index!);
      const after = /stream\r?\n/g;
      after.lastIndex = m.index!;
      const s = after.exec(raw);
      if (!s) return null;
      const dict = raw.slice(Math.max(0, objAt), s.index);
      // Only plain zlib streams are understood (no other filter, no row predictor).
      if (!/\/FlateDecode/.test(dict) || /\/(LZWDecode|ASCIIHexDecode|ASCII85Decode|Crypt)\b/.test(dict) || /\/Predictor\s+(?!1\b)\d+/.test(dict)) return null;
      const start = s.index + s[0].length;
      const len = /\/Length\s+(\d+)(?!\d|\s+\d+\s+R)/.exec(dict);
      let end = len ? start + Number(len[1]) : -1;
      // Trust /Length only when "endstream" really follows it.
      if (end < 0 || end > raw.length || !/^\s*endstream/.test(raw.slice(end, end + 12))) end = raw.indexOf('endstream', start);
      if (end < 0) return null;
      const text = await inflate(bytes.subarray(start, end), budget);
      if (text == null) return null;
      budget -= text.length;
      all += '\n' + text;
    }
    const marked = /\/MarkInfo\s*<<[^>]*?\/Marked\s*true/.test(all) || (/\/MarkInfo\s*\d+\s+\d+\s+R/.test(all) && /\/Marked\s*true/.test(all));
    const tagged = marked && /\/StructTreeRoot/.test(all);
    const lang = [...all.matchAll(/\/Lang\s*(?:\(([^)]*)\)|<([0-9A-Fa-f\s]*)>)/g)].some((m) => (m[1] ?? m[2] ?? '').trim() !== '');
    const infoTitle = [...all.matchAll(/\/Title\s*(?:\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]*)>)/g)].some((m) => {
      if (m[1] != null) return m[1].trim() !== '';
      const hex = (m[2] ?? '').replace(/\s/g, '').toUpperCase();
      return hex.length > 4 && hex !== 'FEFF';
    });
    // XMP metadata is plain text inside the file: <dc:title><rdf:Alt><rdf:li>Name</rdf:li>...
    const xmpTitle = [...all.matchAll(/<dc:title>([\s\S]*?)<\/dc:title>/g)].some((m) => [...m[1].matchAll(/<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/g)].some((li) => li[1].trim() !== ''));
    // A file with real text lists fonts in its page resources; a scan has none.
    const text = /\/Font(?![A-Za-z])/.test(all);
    return { tagged, lang, title: infoTitle || xmpTitle, text, encrypted: false };
  } catch {
    return null;
  }
}

/** Which of the four rules a PDF breaks. Picture-only PDFs get just that one. */
export function pdfProblems(f: PdfFacts): { rule: string; note: string }[] {
  if (f.encrypted) return [];
  if (!f.text) return [{ rule: 'pdf-image-only', note: 'No real text: the pages are pictures, so a screen reader reads nothing' }];
  const out: { rule: string; note: string }[] = [];
  if (!f.tagged) out.push({ rule: 'pdf-not-tagged', note: 'No tags: a screen reader cannot tell headings, lists and reading order' });
  if (!f.lang) out.push({ rule: 'pdf-no-language', note: 'No document language is set' });
  if (!f.title) out.push({ rule: 'pdf-no-title', note: 'No document title is set' });
  return out;
}
