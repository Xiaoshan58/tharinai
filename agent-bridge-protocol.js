// Shared protocol definitions for the THARIN AI local agent bridge.
// Browser-safe and Worker-safe: no Node APIs are used here.

export const BRIDGE_TOOL_IDS = Object.freeze([
  'readFile',
  'writeFile',
  'listDirectory',
  'runCommand',
  'installDependency',
  'runTests',
  'git',
]);

export const DEFAULT_BRIDGE_CAPABILITIES = Object.freeze([...BRIDGE_TOOL_IDS]);

export const APPROVAL_TOOL_IDS = Object.freeze([
  'writeFile',
  'runCommand',
  'installDependency',
  'git',
]);

const BLOCKED_COMMAND_PATTERNS = [
  /\brm\s+-rf\b/i,
  /\brmdir\b[\s\S]{0,40}\/[sSqQ]/,
  /\bdel\b[\s\S]{0,40}\/[sSqQ]/,
  /\berase\b/i,
  /\bformat\b/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bdiskpart\b/i,
  /\bgit\s+(?:push|pull|fetch|clone|remote)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-fd/i,
  /\bdrop\s+(table|database)\b/i,
  /\bdelete\s+from\b/i,
  /\btruncate\s+table\b/i,
  /\bkubectl\s+delete\b/i,
  /\bdocker\s+rm\b/i,
];

const ALLOWED_COMMAND_PREFIXES = [
  'node', 'npm', 'npx', 'git', 'python', 'py', 'pytest',
  'ls', 'dir', 'pwsh', 'powershell', 'cmd', 'type', 'cat',
];

const BRIDGE_TOOL_ID_SET = new Set(BRIDGE_TOOL_IDS.map(id => id.toLowerCase()));
const APPROVAL_TOOL_ID_SET = new Set(APPROVAL_TOOL_IDS.map(id => id.toLowerCase()));

export function isBridgeTool(toolId) {
  return BRIDGE_TOOL_ID_SET.has(String(toolId || '').toLowerCase());
}

export function requiresBridgeApproval(toolId) {
  return APPROVAL_TOOL_ID_SET.has(String(toolId || '').toLowerCase());
}

export function normalizeCapabilities(list) {
  if (!Array.isArray(list)) return [...DEFAULT_BRIDGE_CAPABILITIES];
  return [...new Set(list.map(item => String(item || '').toLowerCase()).filter(isBridgeTool))];
}

export function analyzeCommand(command) {
  const text = String(command || '').trim();
  if (!text) return { allowed: false, destructive: false, reason: 'Empty command.' };
  if (/[\r\n|;&<>`]|\$\(/.test(text)) {
    return { allowed: false, destructive: false, reason: 'Shell chaining, redirects, and command substitution are blocked.' };
  }

  const destructive = BLOCKED_COMMAND_PATTERNS.some(pattern => pattern.test(text));
  if (destructive) {
    return { allowed: false, destructive: true, reason: 'Destructive commands are blocked by the bridge.' };
  }

  const first = text.split(/\s+/)[0].replace(/\\/g, '/').split('/').pop().toLowerCase();
  if (!ALLOWED_COMMAND_PREFIXES.includes(first)) {
    return { allowed: false, destructive: false, reason: `Command "${first}" is not in the bridge allowlist.` };
  }
  return { allowed: true, destructive: false, reason: '' };
}

export function normalizeBridgeResult(result = {}) {
  const ok = result.ok === true;
  const evidence = String(result.evidence ?? result.output ?? result.message ?? '').trim().slice(0, 4000);
  return {
    ok: ok && evidence.length > 0,
    evidence,
    files: Array.isArray(result.files) ? result.files.slice(0, 50).map(String) : [],
    tests: Array.isArray(result.tests) ? result.tests.slice(0, 50).map(String) : [],
    blockerCode: String(result.blockerCode || '').slice(0, 80),
    error: String(result.error || '').slice(0, 1000),
    at: new Date().toISOString(),
  };
}

export function bridgeCommandRequest(tool, input, sessionToken) {
  return {
    tool: String(tool || '').toLowerCase(),
    input: input && typeof input === 'object' && !Array.isArray(input) ? input : {},
    sessionToken: String(sessionToken || ''),
  };
}
