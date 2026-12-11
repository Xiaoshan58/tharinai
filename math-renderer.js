import { escapeHtml } from './web-search/citations.js';

// Protect formulas before Markdown formatting, and leave code spans and fences alone.
export function extractMath(text) {
  const source = String(text || '');
  let prefix = '\u0000MATH';
  while (source.includes(prefix)) prefix += 'M';
  const formulas = [];
  const pattern = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\$\$[^`]+?\$\$|\\\[[^`]+?\\\]|\\\([^`\n]+?\\\)|\$(?!\d+(?:[.,]\d+)*(?:\s|[,.!?;:]|$))(?!\s)(?:[^$\\`\n]|\\(?!\$)[^\n])+?(?<!\s)\$(?!\d)/g;
  const result = source.replace(pattern, (match, offset) => {
    if (match.startsWith('`')) return match;
    let backslashes = 0;
    for (let i = offset - 1; i >= 0 && source[i] === '\\'; i -= 1) backslashes += 1;
    if (backslashes % 2 || (match.startsWith('$') && source[offset - 1] === '$')) return match;
    const display = match.startsWith('$$') || match.startsWith('\\[');
    const delimiterLength = match.startsWith('$') && !display ? 1 : 2;
    const token = `${prefix}${formulas.length}\u0000`;
    formulas.push({ raw: match, tex: match.slice(delimiterLength, -delimiterLength), display });
    return token;
  });
  return { text: result, formulas, prefix };
}

export function replaceMathPlaceholders(html, math, katex) {
  return math.formulas.reduce((result, formula, index) => {
    const token = `${math.prefix}${index}\u0000`;
    const rendered = katex && typeof katex.renderToString === 'function'
      ? katex.renderToString(formula.tex, { displayMode: formula.display, throwOnError: false, trust: false })
      : escapeHtml(formula.raw);
    return result.replace(token, () => `<span class="${formula.display ? 'math-display' : 'math-inline'}">${rendered}</span>`);
  }, html);
}
