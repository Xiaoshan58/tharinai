import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCitations, extractCitationNumbers, safeCitationUrl } from '../citations.js';

const sources = [
  { id: 1, title: 'Example <b>Title</b>', url: 'https://example.com/a', domain: 'example.com' },
  { id: 2, title: 'Second', url: 'https://news.example.org/story', domain: 'news.example.org' },
];

test('valid [n] markers become links to the original pages', () => {
  const html = renderCitations('<p>Fact one [1] and fact two [2].</p>', sources);
  assert.match(html, /<a class="citation" href="https:\/\/example\.com\/a"[^>]*>\[1\]<\/a>/);
  assert.match(html, /href="https:\/\/news\.example\.org\/story"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /target="_blank"/);
});

test('unknown citation numbers are left as plain text (no invented sources)', () => {
  const html = renderCitations('<p>Unsupported claim [9].</p>', sources);
  assert.ok(html.includes('[9]'));
  assert.ok(!html.includes('href="undefined"'));
  assert.equal((html.match(/<a /g) || []).length, 0);
});

test('source titles are HTML-escaped in citation attributes', () => {
  const html = renderCitations('<p>x [1]</p>', sources);
  assert.ok(!html.includes('<b>Title</b>'));
  assert.match(html, /&lt;b&gt;Title&lt;\/b&gt;/);
});

test('unsafe or non-https source URLs are never linked', () => {
  const bad = [
    { id: 1, title: 'x', url: 'javascript:alert(1)', domain: 'x' },
    { id: 2, title: 'y', url: 'http://insecure.example.com', domain: 'y' },
    { id: 3, title: 'z', url: 'https://user:pw@example.com', domain: 'z' },
    { id: 4, title: 'w', url: 'https://localhost/admin', domain: 'w' },
  ];
  const html = renderCitations('<p>[1] [2] [3] [4]</p>', bad);
  assert.equal((html.match(/<a /g) || []).length, 0);
  assert.equal(safeCitationUrl('javascript:alert(1)'), '');
});

test('markers inside code blocks and existing links are untouched', () => {
  const html = renderCitations('<pre><code>arr[1]</code></pre><p>see [1]</p><a href="https://x.test">[2]</a>', sources);
  assert.ok(html.includes('<pre><code>arr[1]</code></pre>'));
  assert.ok(html.includes('<a href="https://x.test">[2]</a>'));
  assert.match(html, /class="citation"[^>]*>\[1\]<\/a>/);
});

test('no sources means the text is returned unchanged', () => {
  assert.equal(renderCitations('<p>[1]</p>', []), '<p>[1]</p>');
  assert.equal(renderCitations('<p>[1]</p>', undefined), '<p>[1]</p>');
});

test('extractCitationNumbers lists unique sorted numbers', () => {
  assert.deepEqual(extractCitationNumbers('a [2] b [1] c [2] [10]'), [1, 2, 10]);
});
