import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSearchPlan,
  needsWebSearch,
  normalizeSearchMode,
  buildSearchQueries,
} from '../policy.js';

test('auto mode skips greetings and timeless questions (English and Khmer)', () => {
  for (const question of ['hello', 'thanks!', 'សួស្តី', 'អរគុណ', 'Explain how photosynthesis works', 'Write a poem about the sea']) {
    const plan = resolveSearchPlan({ question, mode: 'auto' });
    assert.equal(plan.shouldSearch, false, question);
    assert.equal(plan.reason, 'auto-skipped', question);
    assert.deepEqual(plan.queries, [], question);
  }
});

test('auto mode searches for current or external information (English and Khmer)', () => {
  const cases = [
    "What's the weather in Phnom Penh today?",
    'latest news about the election',
    'bitcoin price now',
    'ព័ត៌មានថ្ងៃនេះ',
    'តម្លៃមាសថ្ងៃនេះប៉ុន្មាន',
    'អាកាសធាតុនៅភ្នំពេញ',
  ];
  for (const question of cases) {
    const plan = resolveSearchPlan({ question, mode: 'auto' });
    assert.equal(plan.shouldSearch, true, question);
    assert.equal(plan.reason, 'auto-detected', question);
    assert.ok(plan.queries.length >= 1, question);
  }
});

test('search queries preserve the original language', () => {
  const question = 'តម្លៃមាសថ្ងៃនេះប៉ុន្មាន';
  const plan = resolveSearchPlan({ question, mode: 'auto' });
  assert.equal(plan.queries[0], question);
});

test('default mode is auto', () => {
  assert.equal(resolveSearchPlan({ question: 'hello' }).shouldSearch, false);
  assert.equal(resolveSearchPlan({ question: 'latest news' }).shouldSearch, true);
});

test('manual mode (on) always searches, even for small talk', () => {
  const plan = resolveSearchPlan({ question: 'hello', mode: 'on' });
  assert.equal(plan.shouldSearch, true);
  assert.equal(plan.reason, 'manual');
  assert.deepEqual(plan.queries, ['hello']);
});

test('off mode never searches, even for fresh questions', () => {
  const plan = resolveSearchPlan({ question: 'latest news today', mode: 'off' });
  assert.equal(plan.shouldSearch, false);
  assert.equal(plan.reason, 'user-off');
  assert.deepEqual(plan.queries, []);
});

test('legacy always mode searches every non-empty question', () => {
  assert.equal(resolveSearchPlan({ question: 'hello', mode: 'always' }).shouldSearch, true);
  assert.equal(resolveSearchPlan({ question: '   ', mode: 'always' }).shouldSearch, false);
});

test('empty question never searches in any mode', () => {
  for (const mode of ['auto', 'on', 'off', 'always']) {
    const plan = resolveSearchPlan({ question: '  ', mode });
    assert.equal(plan.shouldSearch, false, mode);
    assert.equal(plan.reason, 'empty-question', mode);
  }
});

test('auto detection uses the latest message, not the whole contextual question', () => {
  const plan = resolveSearchPlan({
    question: 'what is the weather today Phnom Penh sunny I like cooking',
    trigger: 'I like cooking',
    mode: 'auto',
  });
  assert.equal(plan.shouldSearch, true); // contextual question still needs search
  const smallTalk = resolveSearchPlan({
    question: 'what is the weather today Phnom Penh sunny thanks',
    trigger: 'thanks',
    mode: 'auto',
  });
  assert.equal(smallTalk.shouldSearch, false);
});

test('short follow-up to a search-worthy question also searches', () => {
  const plan = resolveSearchPlan({
    question: 'latest news about the French president and his age',
    trigger: 'and his age?',
    mode: 'auto',
  });
  assert.equal(plan.shouldSearch, true);
  assert.equal(plan.reason, 'auto-follow-up');
});

test('normalizeSearchMode accepts valid modes and falls back safely', () => {
  assert.equal(normalizeSearchMode('ON'), 'on');
  assert.equal(normalizeSearchMode('off'), 'off');
  assert.equal(normalizeSearchMode(undefined), 'auto');
  assert.equal(normalizeSearchMode('banana'), 'auto');
  assert.equal(normalizeSearchMode(undefined, 'always'), 'always');
  assert.equal(normalizeSearchMode('banana', 'bad'), 'auto');
  assert.equal(normalizeSearchMode(true), 'auto');
});

test('explicit search prefix is stripped from queries', () => {
  assert.deepEqual(buildSearchQueries('search the web: angkor wat opening hours'), ['angkor wat opening hours']);
  assert.equal(needsWebSearch('search the web: anything'), true);
});
