export const MAX_EXTRACTED_CHARS = 250000;

export function truncateDocumentText(text, max = MAX_EXTRACTED_CHARS) {
  const clean = String(text || '').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}\n\n[Document text truncated after ${max.toLocaleString()} characters.]`;
}

export function decodeXmlEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function docxXmlToText(xml, max = MAX_EXTRACTED_CHARS) {
  const withBreaks = String(xml || '')
    .replace(/<w:tab\b[^>]*\/?>/gi, '\t')
    .replace(/<w:br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n\n');
  const withoutTags = withBreaks.replace(/<[^>]+>/g, '');
  const text = decodeXmlEntities(withoutTags)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return truncateDocumentText(text, max);
}

export async function extractDocxText(file, JSZip) {
  if (!JSZip || typeof JSZip.loadAsync !== 'function') {
    throw new Error('Word reader could not be loaded.');
  }
  const zip = await JSZip.loadAsync(file);
  const documentXml = zip.file('word/document.xml');
  if (!documentXml) throw new Error('This Word file has no readable document body.');
  const xml = await documentXml.async('string');
  const text = docxXmlToText(xml);
  if (!text) throw new Error('No readable text found in this Word document.');
  return { text, meta: 'Word document' };
}

export function rtfToText(raw, max = MAX_EXTRACTED_CHARS) {
  const text = String(raw || '')
    .replace(/\\u(-?\d+)\??/g, (_, code) => String.fromCodePoint(Number(code) < 0 ? Number(code) + 65536 : Number(code)))
    .replace(/\\par[d]?\b\s?/gi, '\n')
    .replace(/\\line\b\s?/gi, '\n')
    .replace(/\\tab\b\s?/gi, '\t')
    .replace(/\\[a-z]+-?\d*\s?/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return truncateDocumentText(text, max);
}

export async function extractRtfText(file) {
  const text = rtfToText(await file.text());
  if (!text) throw new Error('No readable text found in this RTF file.');
  return { text, meta: 'Rich text document' };
}

export async function extractTextFile(file) {
  const text = truncateDocumentText(await file.text());
  if (!text) throw new Error('This file is empty.');
  return { text, meta: 'Text file' };
}

export async function extractPdfText(file, pdfjsLib, maxPages = 100) {
  if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
    throw new Error('PDF reader could not be loaded.');
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  const pageCount = Number(pdf.numPages) || 0;
  if (!pageCount) throw new Error('This PDF has no pages.');
  const parts = [];
  for (let pageNumber = 1; pageNumber <= Math.min(pageCount, maxPages); pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const line = (content.items || []).map(item => String(item.str || '')).join(' ').trim();
    if (line) parts.push(line);
  }
  const text = truncateDocumentText(parts.join('\n\n'));
  if (!text) throw new Error('No selectable text found in this PDF. It may be a scanned image.');
  const pageLabel = `${pageCount} page${pageCount === 1 ? '' : 's'}`;
  const truncated = pageCount > maxPages ? `, first ${maxPages} read` : '';
  return { text, meta: `PDF · ${pageLabel}${truncated}` };
}
