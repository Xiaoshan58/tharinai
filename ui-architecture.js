// Pure, browser-safe parser and renderer for Generative UI architecture diagrams.
// The model emits a fenced ```ui-architecture JSON block; the chat UI turns it
// into interactive cards instead of showing raw JSON or a code block.

const COMPLETE_FENCE = /(?:###\s*File:\s*([^\n\r`]+)\s*)?```ui-architecture[ \t]*\r?\n([\s\S]*?)```/gi;
const OPEN_FENCE = /(?:###\s*File:\s*([^\n\r`]+)\s*)?```ui-architecture[ \t]*\r?\n((?:(?!```)[\s\S])*)$/i;

const VARIANTS = new Set(['primary', 'muted', 'accent', 'outline']);
const MAX_LAYERS = 40;
const MAX_ITEMS = 12;
const MAX_GRID_CARDS = 24;
const MAX_TITLE = 120;
const MAX_SUBTITLE = 180;
const MAX_ITEM = 120;

export function escapeArchHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function cleanItems(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  return value
    .map(item => cleanText(item, MAX_ITEM))
    .filter(Boolean)
    .slice(0, MAX_ITEMS);
}

/**
 * Validates and normalizes a parsed payload. Returns null when the structure
 * is unusable, so the caller can fall back to showing the original code block.
 */
export function parseArchitecturePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (!Array.isArray(payload.layers) || !payload.layers.length || payload.layers.length > MAX_LAYERS) return null;

  const layers = [];
  for (const layer of payload.layers) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) return null;

    if (layer.type === 'card') {
      const title = cleanText(layer.title, MAX_TITLE);
      if (!title) return null;
      const subtitle = layer.subtitle === undefined || layer.subtitle === null
        ? ''
        : cleanText(layer.subtitle, MAX_SUBTITLE);
      if (subtitle === null) return null;
      const items = cleanItems(layer.items);
      if (!items) return null;
      layers.push({
        type: 'card',
        variant: VARIANTS.has(layer.variant) ? layer.variant : 'muted',
        title,
        subtitle,
        items,
      });
      continue;
    }

    if (layer.type === 'grid') {
      if (!Array.isArray(layer.cards) || !layer.cards.length || layer.cards.length > MAX_GRID_CARDS) return null;
      const columns = Number.isInteger(layer.columns) && layer.columns >= 1 && layer.columns <= 4
        ? layer.columns
        : 2;
      const cards = [];
      for (const card of layer.cards) {
        if (!card || typeof card !== 'object' || Array.isArray(card)) return null;
        const cardTitle = cleanText(card.title, MAX_TITLE);
        if (!cardTitle) return null;
        const cardSubtitle = card.subtitle === undefined || card.subtitle === null
          ? ''
          : cleanText(card.subtitle, MAX_SUBTITLE);
        if (cardSubtitle === null) return null;
        cards.push({ title: cardTitle, subtitle: cardSubtitle });
      }
      layers.push({ type: 'grid', columns, cards: cards.slice(0, MAX_GRID_CARDS) });
      continue;
    }

    return null;
  }

  return { layers };
}

function parseRaw(raw) {
  try {
    return parseArchitecturePayload(JSON.parse(String(raw || '').trim()));
  } catch {
    return null;
  }
}

const STRUCTURE_KEYWORDS = /\b(roadmap|plan|planning|structure|architecture|workflow|pipeline|process|phases?|steps?|milestones?|implementation|deployment|sequence|breakdown|outline|framework|checklist|timeline)\b|ផែនការ|រចនាសម្ព័ន្ធ|ជំហាន|ដំណើរការ|ផែន/iu;

function cleanStructuredLine(value) {
  return String(value || '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Turns a markdown roadmap/plan/structure answer into a diagram payload when
 * the model did not emit an explicit ui-architecture block. Code fences are
 * ignored so normal programming answers are not converted.
 */
export function buildArchitectureFromStructuredText(text, question = '') {
  const source = String(text || '').replace(/```[\s\S]*?```/g, ' ');
  const askedForStructure = STRUCTURE_KEYWORDS.test(String(question || '')) || STRUCTURE_KEYWORDS.test(source);
  if (!askedForStructure) return null;

  const sections = [];
  let current = null;
  source.split(/\r?\n/).forEach(line => {
    const heading = line.match(/^#{2,4}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const title = cleanStructuredLine(heading[1]);
      if (title) {
        current = { title, items: [] };
        sections.push(current);
      }
      return;
    }
    const item = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$/);
    if (item && current) {
      const value = cleanStructuredLine(item[1]);
      if (value) current.items.push(value);
    }
  });

  if (sections.length < 2) return null;
  const totalItems = sections.reduce((total, section) => total + section.items.length, 0);
  if (totalItems < 3) return null;

  const primary = sections[0];
  const primaryIsOverview = /roadmap|plan|structure|overview|framework|ផែនការ|រចនាសម្ព័ន្ធ/iu.test(primary.title);
  const variants = ['muted', 'accent', 'outline'];
  const layers = [{
    type: 'card',
    variant: 'primary',
    title: primaryIsOverview ? primary.title : 'Plan overview',
    subtitle: primaryIsOverview ? 'Auto-generated structure' : primary.title,
    items: primary.items.slice(0, 4),
  }];

  sections.slice(1).forEach((section, index) => {
    layers.push({
      type: 'card',
      variant: variants[index % variants.length],
      title: section.title,
      items: section.items.slice(0, 5),
    });
  });

  const payload = parseArchitecturePayload({ layers: layers.slice(0, MAX_LAYERS) });
  if (!payload) return null;
  return { payload, raw: JSON.stringify(payload, null, 2) };
}

/**
 * Replaces complete ui-architecture fences with unique placeholders. An
 * unfinished fence at the end becomes a lightweight pending placeholder so
 * streamed answers never flash raw JSON while it is still arriving.
 */
export function extractArchitectureBlocks(text) {
  const source = String(text || '');
  const prefix = `\u0000UIARCH-${Math.random().toString(36).slice(2)}-`;
  const blocks = [];
  const token = () => `${prefix}${blocks.length}\u0000`;

  let output = source.replace(COMPLETE_FENCE, (match, _filename, raw) => {
    const payload = parseRaw(raw);
    if (!payload) return match;
    const id = blocks.length;
    blocks.push({ payload, raw: String(raw || '').trim(), pending: false });
    return `${prefix}${id}\u0000`;
  });

  const pending = output.match(OPEN_FENCE);
  if (pending) {
    output = output.slice(0, pending.index) + token();
    blocks.push({ raw: '', pending: true });
  }

  return { text: output, blocks, prefix };
}

function renderItems(items, variant) {
  if (!items.length) return '';
  return `<span class="arch-items">${items
    .map(item => `<span class="arch-item arch-item-${variant}">${escapeArchHtml(item)}</span>`)
    .join('')}</span>`;
}

function renderCard(card, variant, label) {
  return (
    `<button type="button" class="arch-card arch-variant-${variant}" data-arch-card aria-pressed="false">` +
      `<span class="arch-card-index">${escapeArchHtml(label)}</span>` +
      `<span class="arch-card-title">${escapeArchHtml(card.title)}</span>` +
      (card.subtitle ? `<span class="arch-card-subtitle">${escapeArchHtml(card.subtitle)}</span>` : '') +
      (card.items ? renderItems(card.items, variant) : '') +
    '</button>'
  );
}

function renderLayer(layer, index) {
  const label = String(index + 1).padStart(2, '0');
  if (layer.type === 'card') {
    return `<div class="arch-layer arch-layer-card">${renderCard(layer, layer.variant, label)}</div>`;
  }
  const cards = layer.cards
    .map((card, cardIndex) => renderCard({ ...card }, 'muted', `${label}.${cardIndex + 1}`))
    .join('');
  return `<div class="arch-layer arch-layer-grid"><div class="arch-grid arch-cols-${layer.columns}">${cards}</div></div>`;
}

export function renderArchitectureHtml(block) {
  if (!block) return '';
  if (block.pending) {
    return (
      '<div class="ui-architecture is-pending" role="status" aria-label="Building architecture diagram">' +
        '<div class="arch-header"><span class="arch-kicker"><span class="arch-dot"></span>Architecture</span></div>' +
        '<div class="arch-pending"><span></span><span></span><span></span><em>Building architecture diagram</em></div>' +
      '</div>'
    );
  }

  const layers = (block.payload?.layers || []).map(renderLayer).join('');
  return (
    '<div class="ui-architecture" role="group" aria-label="Architecture diagram">' +
      '<div class="arch-header">' +
        '<span class="arch-kicker"><span class="arch-dot"></span>Architecture</span>' +
        `<button type="button" class="arch-copy" data-json="${encodeURIComponent(block.raw || '')}">Copy JSON</button>` +
      '</div>' +
      `<div class="arch-flow">${layers}</div>` +
    '</div>'
  );
}

/** Puts rendered diagram HTML back after markdown/citation processing. */
export function replaceArchitecturePlaceholders(html, blocks = [], prefix = '') {
  let output = String(html || '');
  if (!blocks.length || !prefix) return output;
  blocks.forEach((block, index) => {
    output = output.split(`${prefix}${index}\u0000`).join(renderArchitectureHtml(block));
  });
  return output;
}
