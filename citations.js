// Pure citation renderer shared by the browser UI and tests.

import { safeWebUrl } from './adapters.js';

export const safeCitationUrl = safeWebUrl;

export function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractCitationNumbers(text) {
  const numbers = new Set();
  for (const match of String(text || '').matchAll(/\[(\d{1,2})\]/g)) numbers.add(Number(match[1]));
  return [...numbers].sort((a, b) => a - b);
}

const SKIP_SEGMENTS = /(<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>|<a\b[^>]*>[\s\S]*?<\/a>)/gi;

/**
 * Turns [n] markers into links only when a matching source was actually returned.
 * Unknown markers stay as plain text so the UI never invents a citation.
 */
export function renderCitations(html, sources = []) {
  const byId = new Map();
  for (const source of Array.isArray(sources) ? sources : []) {
    const id = Number(source?.id);
    const url = safeWebUrl(source?.url);
    if (Number.isInteger(id) && id > 0 && url && !byId.has(id)) {
      byId.set(id, {
        url,
        title: escapeHtml(source.title || 'Untitled source').slice(0, 240),
        domain: escapeHtml(source.domain || new URL(url).hostname).slice(0, 160),
      });
    }
  }
  if (!byId.size) return String(html || '');

  return String(html || '')
    .split(SKIP_SEGMENTS)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(/\[(\d{1,2})\]/g, (marker, rawId) => {
        const id = Number(rawId);
        const source = byId.get(id);
        if (!source) return marker;
        const label = `${source.domain} — ${source.title}`;
        return `<a class="citation" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" title="${label}" aria-label="Source ${id}: ${label}">[${id}]</a>`;
      });
    })
    .join('');
}
