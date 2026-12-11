// Search orchestration: decisions -> provider adapters -> evidence. No AI model calls here.

import { getSearchConfig, createSearchAdapter } from './adapters.js';
import { buildEvidenceBlock, buildSearchSystemPrompt } from './evidence.js';

const memoryBuckets = new Map();

export { buildSearchSystemPrompt };

export function resetRateLimitForTests() {
  memoryBuckets.clear();
}

async function hashIdentifier(value) {
  const data = new TextEncoder().encode(String(value || ''));
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  let hash = 2166136261;
  for (const byte of data) hash = Math.imul(hash ^ byte, 16777619);
  return (hash >>> 0).toString(16);
}

async function consumeRateLimit({ config, identifier, now, env }) {
  const bucket = Math.floor(now / config.rateWindowMs);
  const storageKey = `search:rl:${await hashIdentifier(`${config.provider}:${bucket}:${identifier || 'anonymous'}`)}`;
  const kv = env.SEARCH_RATE_KV;

  if (kv && typeof kv.get === 'function' && typeof kv.put === 'function') {
    const raw = await kv.get(storageKey);
    const count = Number.parseInt(raw || '0', 10) || 0;
    if (count >= config.rateLimit) return false;
    await kv.put(storageKey, String(count + 1), { expirationTtl: Math.ceil(config.rateWindowMs / 1000) + 5 });
    return true;
  }

  const existing = memoryBuckets.get(storageKey);
  if (existing && existing.expiresAt > now) {
    if (existing.count >= config.rateLimit) return false;
    existing.count += 1;
    return true;
  }
  memoryBuckets.set(storageKey, { count: 1, expiresAt: now + config.rateWindowMs });
  return true;
}

function failureResult(code, message, queries, config) {
  return {
    status: 'error',
    code,
    message,
    queries,
    sources: [],
    evidence: '',
    answer: '',
    provider: config.provider,
    searchedAt: new Date().toISOString(),
  };
}

export async function runWebSearch({
  question,
  plan,
  env = {},
  config = null,
  fetchImpl = globalThis.fetch,
  identifier = 'anonymous',
  now = Date.now(),
} = {}) {
  const resolvedConfig = config || getSearchConfig(env);
  const queries = Array.isArray(plan?.queries) ? plan.queries.slice(0, resolvedConfig.maxQueries) : [];

  if (!plan?.shouldSearch || !queries.length) {
    return { status: 'skipped', code: 'NOT_REQUESTED', message: '', queries, sources: [], evidence: '', answer: '', provider: resolvedConfig.provider, searchedAt: new Date().toISOString() };
  }
  if (!resolvedConfig.apiKey) {
    return failureResult('SEARCH_NOT_CONFIGURED', 'Web search is not configured on the server. / ការស្វែងរកលើគេហទំព័រមិនទាន់បានកំណត់រចនាសម្ព័ន្ធ។', queries, resolvedConfig);
  }

  try {
    if (!await consumeRateLimit({ config: resolvedConfig, identifier, now, env })) {
      return failureResult('SEARCH_RATE_LIMITED', 'Web search is busy right now. Please try again shortly. / ការស្វែងរកកំពុងរវល់។ សូមព្យាយាមម្ដងទៀត។', queries, resolvedConfig);
    }
  } catch {
    return failureResult('SEARCH_RATE_LIMITED', 'Web search is temporarily unavailable. / ការស្វែងរកមិនអាចប្រើបានជាបណ្ដោះអាសន្ន។', queries, resolvedConfig);
  }

  let adapter;
  try {
    adapter = createSearchAdapter(resolvedConfig);
  } catch {
    return failureResult('UNSUPPORTED_PROVIDER', 'The configured search provider is not supported. / អ្នកផ្ដល់សេវាស្វែងរកមិនត្រូវបានគាំទ្រទេ។', queries, resolvedConfig);
  }

  const collected = [];
  const seenUrls = new Set();
  const answers = [];
  let lastError = null;

  for (const query of queries) {
    try {
      const results = await adapter({ query, config: resolvedConfig, fetchImpl });
      if (results?.answer) answers.push(String(results.answer));
      for (const result of results) {
        if (seenUrls.has(result.url)) continue;
        seenUrls.add(result.url);
        collected.push({ ...result, id: collected.length + 1, query });
        if (collected.length >= resolvedConfig.maxResults) break;
      }
    } catch (error) {
      lastError = error;
    }
    if (collected.length >= resolvedConfig.maxResults) break;
  }

  if (!collected.length) {
    const code = lastError?.code || 'SEARCH_FAILED';
    const message = code === 'SEARCH_RATE_LIMITED'
      ? 'The search provider is rate limiting requests. / អ្នកផ្ដល់សេវាស្វែងរកកំពុងកំណត់ចំនួនសំណើ។'
      : code === 'SEARCH_TIMEOUT'
        ? 'The web search timed out. / ការស្វែងរកហួសពេលកំណត់។'
        : code === 'SEARCH_NOT_CONFIGURED'
          ? 'Web search key is missing or invalid. / សោស្វែងរកបរាជ័យ ឬមិនត្រឹមត្រូវ។'
          : code === 'SEARCH_PLAN_LIMIT'
            ? 'The search provider monthly limit is reached. / អនុគ្រោះគ្មានឥណទានស្វែងរកនៅខែនេះទៀត។'
            : code === 'SEARCH_PROVIDER_BUSY'
              ? 'The search provider is busy. Please try again shortly. / អ្នកផ្ដល់សេវាស្វែងរកកំពុងរវល់។'
              : 'Web search failed or no sources were available. / ការស្វែងរកបរាជ័យ ឬគ្មានប្រភពអាចប្រើបាន។';
    return failureResult(code, message, queries, resolvedConfig);
  }

  const evidence = await buildEvidenceBlock(collected, resolvedConfig, { fetchImpl });
  if (!evidence) {
    return failureResult('NO_SOURCES', 'Search returned results, but no usable source content was available. / មានលទ្ធផល ប៉ុន្តែគ្មានខ្លឹមសារប្រភពអាចប្រើបាន។', queries, resolvedConfig);
  }

  return {
    status: 'ok',
    code: 'OK',
    message: '',
    queries,
    sources: collected.slice(0, resolvedConfig.maxResults).map(source => ({
      id: source.id,
      title: source.title,
      url: source.url,
      domain: source.domain,
      snippet: source.snippet,
    })),
    evidence,
    answer: answers[0] || '',
    provider: resolvedConfig.provider,
    searchedAt: new Date().toISOString(),
  };
}

export function toSearchEvents(result) {
  if (!result || result.status === 'skipped') return [];
  if (result.status === 'ok') {
    return [
      { type: 'web_search_status', status: 'complete', sourceCount: result.sources.length, message: '' },
      { type: 'web_search_results', sources: result.sources },
    ];
  }
  return [
    { type: 'web_search_status', status: 'error', code: result.code, sourceCount: 0, message: result.message },
    { type: 'web_search_results', sources: [] },
  ];
}
