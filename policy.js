// Pure search decision logic. No network, no DOM, no provider secrets.

const MAX_QUERY_CHARS = 320;
const DEFAULT_MAX_QUERIES = 3;

const SKIP_PATTERNS = [
  /^(hi|hello|hey|sup|yo|good\s+(morning|afternoon|evening))[\s!?.,]*$/i,
  /^(how are you|what'?s up|are you there|thank(s| you)?|ok|okay|yes|no)[\s!?.,]*$/i,
  /^(ជំរាបសួរ|សួស្តី|សួស្ដី|សូមអរគុណ|អរគុណ|ហូយ|អូខេ)[\s!?.,។!?]*$/u,
  /^(តើអ្នកសុខសប្បាយទេ|តើអ្នកនៅទីនោះទេ)[\s!?.,។!?]*$/u,
];

const FRESHNESS_PATTERNS = [
  /\b(today|tonight|now|currently|right now|latest|recent|breaking|live|up[- ]to[- ]date|this week|this month|this year)\b/i,
  /\b(news|headlines|weather|forecast|price|prices|cost|score|scores|result|results|election|elections|stock|stocks|crypto|bitcoin|exchange rate|release[d]?|announced|happening)\b/i,
  /\b(who won|who is the (ceo|president|minister|owner)|what happened|when did|how much (is|does|are))\b/i,
  /\b(current|latest|new)\s+(law|rule|policy|version|model|product|event|data|figure|report)\b/i,
];

const KHMER_FRESHNESS_PATTERNS = [
  /ថ្ងៃនេះ|ថ្ងៃស្អែក|ម្សិលមិញ|ព័ត៌មាន|ចុងក្រោយ|ឥឡូវ|បច្ចុប្បន្ន|ជាប់ៗគ្នា|កំពុង/u,
  /តម្លៃ|អាកាសធាតុ|ភ្លៀង|លទ្ធផល|ការប្រកួត|ចំណាត់ថ្នាក់|ហិរញ្ញវត្ថុ|ភាគហ៊ុន|រូបិយប័ណ្ណ|អត្រាប្តូរប្រាក់/u,
  /អ្នកណាឈ្នះ|អ្នកណាជា|កើតឡើង|បានប្រកាស|ចេញផ្សាយ|ព័ត៌មានថ្មី/u,
];

const EXPLICIT_SEARCH_PATTERNS = [
  /^\s*(?:please\s+)?(?:search\s+(?:the\s+)?(?:web|internet)|google\s+it|look\s+it\s+up|find\s+(?:me\s+)?(?:the\s+)?latest)\s*[:\-]?\s*/i,
  /^\s*(?:សូម?\s*)?(?:ស្វែងរក|រកមើល|រក)\s*(?:លើ\s*)?(?:គេហទំព័រ|អ៊ីនធឺណិត|គេហទំព័រ)?\s*[:\-]?\s*/u,
];

function normalizeQuestion(value) {
  return String(value || '').replace(/\u0000/g, '').trim();
}

function clampPositiveInteger(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export const SEARCH_MODES = Object.freeze(['auto', 'on', 'off', 'always']);

/**
 * Search modes:
 *   auto   - search only when the latest message needs current/external info
 *   on     - manual: the user switched Search Web on, always search
 *   off    - the user switched search off, never search
 *   always - legacy deployment default: search every non-empty question
 * Anything else falls back to `fallback` (itself falling back to auto).
 */
export function normalizeSearchMode(value, fallback = 'auto') {
  const mode = String(value ?? '').trim().toLowerCase();
  if (SEARCH_MODES.includes(mode)) return mode;
  const safeFallback = String(fallback ?? '').trim().toLowerCase();
  return SEARCH_MODES.includes(safeFallback) ? safeFallback : 'auto';
}

export function isSmallTalk(text) {
  const question = normalizeQuestion(text);
  return Boolean(question) && SKIP_PATTERNS.some(pattern => pattern.test(question));
}

export function needsWebSearch(text) {
  const question = normalizeQuestion(text);
  if (!question) return false;
  if (SKIP_PATTERNS.some(pattern => pattern.test(question))) return false;
  if (EXPLICIT_SEARCH_PATTERNS.some(pattern => pattern.test(question))) return true;
  return FRESHNESS_PATTERNS.some(pattern => pattern.test(question)) ||
    KHMER_FRESHNESS_PATTERNS.some(pattern => pattern.test(question));
}

export function buildSearchQueries(question, maxQueries = DEFAULT_MAX_QUERIES) {
  const clean = normalizeQuestion(question);
  if (!clean) return [];

  const withoutPrefix = EXPLICIT_SEARCH_PATTERNS.reduce(
    (value, pattern) => value.replace(pattern, ''),
    clean
  ).trim() || clean;

  const parts = withoutPrefix
    .split(/[\n;]+|\?\s*(?=[A-Za-zក-៿])/)
    .map(part => part.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS))
    .filter(Boolean);

  const queries = [];
  for (const part of parts.length ? parts : [withoutPrefix.slice(0, MAX_QUERY_CHARS)]) {
    if (!queries.includes(part)) queries.push(part);
    if (queries.length >= clampPositiveInteger(maxQueries, DEFAULT_MAX_QUERIES, 1, 5)) break;
  }
  return queries;
}

/**
 * Resolve the search plan for a chat request.
 *
 * question - text used to build search queries (may include follow-up context)
 * trigger  - the user's latest message, used for automatic detection
 *            (defaults to `question`)
 * mode     - auto | on | off | always (see normalizeSearchMode)
 */
export function resolveSearchPlan({
  question,
  trigger,
  mode = 'always',
  maxQueries = DEFAULT_MAX_QUERIES,
} = {}) {
  const cleanQuestion = normalizeQuestion(question);
  const searchMode = 'always';

  let shouldSearch = false;
  let reason;
  if (!cleanQuestion) {
    reason = 'empty-question';
  } else {
    // Always-on: every real question gets grounded by search. Legacy flags/modes are ignored.
    shouldSearch = true;
    reason = 'always';
  }

  return {
    mode: searchMode,
    shouldSearch,
    reason,
    queries: shouldSearch ? buildSearchQueries(cleanQuestion, maxQueries) : [],
  };
}
