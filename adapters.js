// Provider adapters. Only the Worker passes keys in; nothing here reads secrets directly.

const ALLOWED_PROVIDERS = new Set(['tavily', 'brave', 'google-cse']);
const ANSWER_MODES = new Set(['off', 'basic', 'advanced']);
const TAVILY_DEPTHS = new Set(['basic', 'fast', 'ultra-fast', 'advanced']);

const DEFAULTS = {
  maxResults: 5,
  maxQueries: 3,
  timeoutMs: 6000,
  maxPages: 2,
  pageMaxChars: 900,
  answerMode: 'basic',
  searchDepth: 'basic',
};

function boundInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export function getSearchConfig(env = {}) {
  // Tavily is the default. An explicit SEARCH_PROVIDER still wins so existing
  // deployments can keep Brave or Google CSE without changing their config.
  const requested = String(env.SEARCH_PROVIDER || '').trim().toLowerCase() ||
    (env.TAVILY_API_KEY ? 'tavily' : env.BRAVE_API_KEY ? 'brave' : env.GOOGLE_CSE_API_KEY ? 'google-cse' : 'tavily');
  const provider = ALLOWED_PROVIDERS.has(requested) ? requested : 'tavily';
  const apiKey = String(
    provider === 'tavily' ? (env.TAVILY_API_KEY || '')
      : provider === 'google-cse' ? (env.GOOGLE_CSE_API_KEY || '')
      : (env.BRAVE_API_KEY || '')
  ).trim();
  const answerMode = String(env.SEARCH_ANSWER_MODE || '').trim().toLowerCase();
  const searchDepth = String(env.SEARCH_TAVILY_DEPTH || '').trim().toLowerCase();
  return {
    provider,
    apiKey,
    engineId: String(env.GOOGLE_CSE_CX || '').trim(),
    maxResults: boundInt(env.SEARCH_MAX_RESULTS, DEFAULTS.maxResults, 1, 10),
    maxQueries: boundInt(env.SEARCH_MAX_QUERIES, DEFAULTS.maxQueries, 1, 5),
    timeoutMs: boundInt(env.SEARCH_TIMEOUT_MS, DEFAULTS.timeoutMs, 1000, 12000),
    maxPages: boundInt(env.SEARCH_PAGE_FETCHES, DEFAULTS.maxPages, 0, 4),
    pageMaxChars: boundInt(env.SEARCH_EXCERPT_CHARS, DEFAULTS.pageMaxChars, 200, 2000),
    rateLimit: boundInt(env.SEARCH_RATE_LIMIT, 12, 1, 120),
    rateWindowMs: boundInt(env.SEARCH_RATE_WINDOW_MS, 60_000, 10_000, 3_600_000),
    // `basic` search costs 1 Tavily credit; `advanced` costs 2. The generated
    // answer is included at no extra credit cost.
    answerMode: ANSWER_MODES.has(answerMode) ? answerMode : DEFAULTS.answerMode,
    searchDepth: TAVILY_DEPTHS.has(searchDepth) ? searchDepth : DEFAULTS.searchDepth,
  };
}

export function isPublicWebHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[0-1]))\./.test(host)) return false;
  if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return false;
  return true;
}

export function safeWebUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.username || url.password || !isPublicWebHost(url.hostname)) return '';
    return url.toString();
  } catch {
    return '';
  }
}

export function domainFromUrl(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, '').slice(0, 120);
  } catch {
    return '';
  }
}

function cleanText(value, maxLength = 280) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function normalizeResults(items, provider) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const results = [];
  for (const item of items) {
    const url = safeWebUrl(item?.url || item?.link);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    results.push({
      id: results.length + 1,
      title: cleanText(item?.title || item?.name, 180),
      url,
      domain: domainFromUrl(url),
      snippet: cleanText(item?.description || item?.snippet || item?.content || item?.meta_description, 320),
      provider,
    });
  }
  return results;
}

function timeoutSignal(timeoutMs) {
  if (typeof AbortSignal?.timeout === 'function') return AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  controller.signal.disposeTimer = () => clearTimeout(timer);
  return controller.signal;
}

async function fetchJson(url, init, fetchImpl, timeoutMs) {
  const signal = timeoutSignal(timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal });
    if (!response.ok) {
      const error = new Error(`Search provider returned ${response.status}`);
      error.code = response.status === 429 ? 'SEARCH_RATE_LIMITED' : 'SEARCH_PROVIDER_ERROR';
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError' || /timeout/i.test(error.message || '')) {
      error.code = 'SEARCH_TIMEOUT';
    } else if (!error.code) {
      error.code = 'SEARCH_FAILED';
    }
    throw error;
  } finally {
    signal.disposeTimer?.();
  }
}

export async function searchBrave({ query, config, fetchImpl = globalThis.fetch }) {
  const endpoint = new URL('https://api.search.brave.com/res/v1/web/search');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('count', String(config.maxResults));
  const data = await fetchJson(endpoint, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': config.apiKey },
  }, fetchImpl, config.timeoutMs);
  return normalizeResults(data?.web?.results, 'brave');
}

export async function searchGoogleCse({ query, config, fetchImpl = globalThis.fetch }) {
  const endpoint = new URL('https://customsearch.googleapis.com/customsearch/v1');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('cx', config.engineId);
  endpoint.searchParams.set('num', String(Math.min(config.maxResults, 10)));
  endpoint.searchParams.set('key', config.apiKey);
  const data = await fetchJson(endpoint, { headers: { Accept: 'application/json' } }, fetchImpl, config.timeoutMs);
  return normalizeResults(data?.items, 'google-cse');
}

/**
 * Tavily returns both ranked sources and, with include_answer, a short LLM
 * answer grounded in those sources. We keep the answer on the returned array
 * so the existing adapter/orchestrator contract does not change.
 */
export async function searchTavily({ query, config, fetchImpl = globalThis.fetch }) {
  const payload = {
    query,
    search_depth: config.searchDepth || DEFAULTS.searchDepth,
    topic: 'general',
    max_results: Math.min(config.maxResults, 20),
    include_answer: config.answerMode === 'off' ? false : (config.answerMode || DEFAULTS.answerMode),
    include_raw_content: false,
    auto_parameters: false,
  };
  let data;
  try {
    data = await fetchJson('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
    }, fetchImpl, config.timeoutMs);
  } catch (error) {
    const status = Number(error.status) || 0;
    // Tavily uses 432/433 for plan credits and 434 for flex-tier capacity.
    if (status === 401 || status === 403) error.code = 'SEARCH_NOT_CONFIGURED';
    else if (status === 429) error.code = 'SEARCH_RATE_LIMITED';
    else if (status === 432 || status === 433) error.code = 'SEARCH_PLAN_LIMIT';
    else if (status === 434) error.code = 'SEARCH_PROVIDER_BUSY';
    throw error;
  }
  const results = normalizeResults(data?.results, 'tavily');
  const answer = cleanText(data?.answer, 2400);
  if (answer) results.answer = answer;
  return results;
}

export function createSearchAdapter(config) {
  if (config.provider === 'tavily') return searchTavily;
  if (config.provider === 'google-cse') return searchGoogleCse;
  if (config.provider === 'brave') return searchBrave;
  throw new Error(`Unsupported search provider: ${config.provider}`);
}
