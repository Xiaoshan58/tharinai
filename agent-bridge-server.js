// Optional local execution bridge for the THARIN AI agent workspace.
// Binds only to 127.0.0.1, requires a token, confines paths to one workspace
// root, and never exposes file or command access through the Cloudflare Worker.
//
// Run from the repository root:
//   node agent-bridge-server.js --root "D:\TharinAi Source"
// Then open http://127.0.0.1:8787/ and enter the printed token in Settings.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BRIDGE_TOOL_IDS,
  DEFAULT_BRIDGE_CAPABILITIES,
  analyzeCommand,
  isBridgeTool,
  normalizeBridgeResult,
  normalizeCapabilities,
  requiresBridgeApproval,
} from './agent-bridge-protocol.js';

const VERSION = 'tharin-local-bridge/1';
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 16000;
const APPROVAL_TTL_MS = 5 * 60 * 1000;
const ORIGIN_PATTERN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;
const HOST_PATTERN = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function errorMessage(error) {
  return error && error.message ? error.message : String(error || 'Unknown error');
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function safeTokenEqual(actual, expected) {
  const left = Buffer.from(String(actual || ''));
  const right = Buffer.from(String(expected || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(new Error(`Invalid JSON body: ${errorMessage(error)}`));
      }
    });
    req.on('error', reject);
  });
}

function resolveInside(root, relativePath) {
  const rootPath = path.resolve(root);
  const value = String(relativePath ?? '.');
  if (!value.trim()) throw Object.assign(new Error('A path is required.'), { blockerCode: 'PATH_REQUIRED' });
  const candidate = path.resolve(rootPath, value);
  const rel = path.relative(rootPath, candidate);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw Object.assign(new Error('Path must stay inside the workspace root.'), { blockerCode: 'PATH_OUTSIDE_ROOT' });
  }
  return { absolute: candidate, relative: rel.split(path.sep).join('/') || '.' };
}

function parseCommandLine(command) {
  const tokens = [];
  let current = '';
  let quote = null;
  let started = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else if (char === '\\' && quote === '"' && index + 1 < command.length) {
        index += 1;
        current += command[index];
      } else {
        current += char;
      }
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) tokens.push(current);
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) throw new Error('Unclosed quote in command.');
  if (started) tokens.push(current);
  return tokens;
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const useShell = process.platform === 'win32' && /^(npm|npx)$/i.test(command);
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        shell: useShell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }

    let output = '';
    let timedOut = false;
    const append = chunk => {
      const text = chunk.toString();
      output = `${output}${text}`.slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs || 60000);

    const onClientClose = () => {
      if (options.res && !options.res.writableEnded) child.kill();
    };
    if (options.res) options.res.once('close', onClientClose);

    const cleanup = () => {
      clearTimeout(timeout);
      if (options.res) options.res.off('close', onClientClose);
    };

    child.on('error', error => {
      cleanup();
      reject(error);
    });
    child.on('close', code => {
      cleanup();
      resolve({ code, output, timedOut });
    });
  });
}

function toolResult(ok, evidence, extra = {}) {
  return normalizeBridgeResult({ ok, evidence, ...extra });
}

async function listDirectoryTool(input, context) {
  const target = resolveInside(context.root, input.path || '.');
  const stats = await fs.stat(target.absolute);
  if (!stats.isDirectory()) throw new Error('listDirectory requires a directory path.');
  const maxDepth = clamp(input.depth ?? 1, 0, 4, 1);
  const maxItems = clamp(input.maxItems ?? 200, 1, 400, 200);
  const lines = [];
  let count = 0;

  async function walk(directory, prefix, depth) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (count >= maxItems) {
        lines.push(`… truncated at ${maxItems} entries`);
        return;
      }
      const relativeName = prefix ? `${prefix}/${entry.name}` : entry.name;
      lines.push(entry.isDirectory() ? `${relativeName}/` : relativeName);
      count += 1;
      if (entry.isDirectory() && depth < maxDepth) {
        await walk(path.join(directory, entry.name), relativeName, depth + 1);
      }
    }
  }

  await walk(target.absolute, '', 0);
  return toolResult(true, `${target.relative}\n${lines.join('\n') || '(empty directory)'}`);
}

async function readFileTool(input, context) {
  const target = resolveInside(context.root, input.path);
  const stats = await fs.stat(target.absolute);
  if (stats.isDirectory()) throw new Error('readFile requires a file path.');
  if (stats.size > 4 * 1024 * 1024) throw new Error('Files larger than 4 MB cannot be read as text.');
  const maxChars = clamp(input.maxChars ?? 16000, 500, 50000, 16000);
  const text = await fs.readFile(target.absolute, 'utf8');
  if (text.includes('\0')) throw new Error('Binary files are not supported by readFile.');
  const truncated = text.length > maxChars;
  return toolResult(true, `${target.relative} (${text.length.toLocaleString()} characters${truncated ? `, showing ${maxChars.toLocaleString()}` : ''}):\n${text.slice(0, maxChars)}`, {
    files: [target.relative],
  });
}

async function writeFileTool(input, context) {
  const target = resolveInside(context.root, input.path);
  if (typeof input.content !== 'string') throw new Error('writeFile requires string content.');
  if (input.content.length > 500000) throw new Error('writeFile content is limited to 500,000 characters.');
  const exists = await fs.stat(target.absolute).then(() => true, () => false);
  if (exists && input.replace !== true) {
    throw Object.assign(new Error('Refusing to overwrite an existing file unless input.replace is true.'), { blockerCode: 'OVERWRITE_NOT_ALLOWED' });
  }
  await fs.mkdir(path.dirname(target.absolute), { recursive: true });
  await fs.writeFile(target.absolute, input.content, 'utf8');
  const verified = await fs.readFile(target.absolute, 'utf8');
  if (verified !== input.content) throw new Error('Write verification failed.');
  const hash = crypto.createHash('sha256').update(verified).digest('hex').slice(0, 16);
  return toolResult(true, `Wrote and verified ${target.relative} (${verified.length.toLocaleString()} characters, sha256:${hash}).`, {
    files: [target.relative],
  });
}

async function executeCommand(command, input, context) {
  const analysis = analyzeCommand(command);
  if (!analysis.allowed) {
    return toolResult(false, '', {
      blockerCode: analysis.destructive ? 'DESTRUCTIVE_COMMAND_BLOCKED' : 'COMMAND_NOT_ALLOWED',
      error: analysis.reason,
    });
  }
  const tokens = parseCommandLine(command);
  const cwd = resolveInside(context.root, input.cwd || '.');
  const stats = await fs.stat(cwd.absolute);
  if (!stats.isDirectory()) throw new Error('Command cwd is not a directory.');
  const timeoutMs = clamp(input.timeoutMs ?? 90000, 1000, 180000, 90000);
  const run = await runProcess(tokens[0], tokens.slice(1), { cwd: cwd.absolute, timeoutMs, res: context.res });
  const header = `$ ${command}`;
  const body = `${header}\n${run.output || '(no output)'}`.trim();
  const evidence = `${body}\nExit code: ${run.code}${run.timedOut ? ' (timed out)' : ''}`;
  return toolResult(run.code === 0 && !run.timedOut, evidence, {
    error: run.code === 0 ? '' : `Command exited with code ${run.code}.`,
    tests: [command],
  });
}

async function runCommandTool(input, context) {
  const command = String(input.command || '').trim();
  if (!command) return toolResult(false, '', { blockerCode: 'COMMAND_REQUIRED', error: 'A command is required.' });
  return executeCommand(command, input, context);
}

async function runTestsTool(input, context) {
  const command = String(input.command || 'npm test').trim();
  return executeCommand(command, input, context);
}

async function installDependencyTool(input, context) {
  const name = String(input.package || input.name || '').trim();
  if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:@[^\s]+)?$/i.test(name) || name.startsWith('-')) {
    return toolResult(false, '', { blockerCode: 'INVALID_PACKAGE', error: 'Invalid package name.' });
  }
  return executeCommand(`npm install ${name} --no-audit --no-fund`, input, context);
}

async function gitTool(input, context) {
  const extra = Array.isArray(input.args) ? input.args : [];
  const rawArgs = [input.subcommand || 'status', ...extra];
  const args = rawArgs.map(item => String(item));
  if (!args.length || !args.every(item => item.length > 0 && !/[\r\n|;&<>`]/.test(item))) {
    return toolResult(false, '', { blockerCode: 'INVALID_GIT_ARGS', error: 'Invalid git arguments.' });
  }
  const command = `git ${args.join(' ')}`;
  const analysis = analyzeCommand(command);
  if (!analysis.allowed) {
    return toolResult(false, '', {
      blockerCode: analysis.destructive ? 'DESTRUCTIVE_COMMAND_BLOCKED' : 'COMMAND_NOT_ALLOWED',
      error: analysis.reason,
    });
  }
  const cwd = resolveInside(context.root, input.cwd || '.');
  const timeoutMs = clamp(input.timeoutMs ?? 60000, 1000, 180000, 60000);
  const run = await runProcess('git', args, { cwd: cwd.absolute, timeoutMs, res: context.res });
  const evidence = `$ ${command}\n${run.output || '(no output)'}\nExit code: ${run.code}`.trim();
  return toolResult(run.code === 0 && !run.timedOut, evidence, {
    error: run.code === 0 ? '' : `git exited with code ${run.code}.`,
    files: [],
    tests: [],
  });
}

export async function executeBridgeTool(toolId, input, context = {}) {
  const tool = String(toolId || '').toLowerCase();
  const payload = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (!isBridgeTool(tool)) {
    return toolResult(false, '', { blockerCode: 'UNKNOWN_TOOL', error: `Unknown bridge tool: ${tool}.` });
  }
  const capabilities = normalizeCapabilities(context.capabilities);
  if (!capabilities.includes(tool)) {
    return toolResult(false, '', { blockerCode: 'CAPABILITY_DISABLED', error: `${tool} is disabled in this bridge.` });
  }
  if (requiresBridgeApproval(tool) && !context.consumeApproval(tool, payload, context.sessionToken)) {
    return toolResult(false, '', { blockerCode: 'APPROVAL_REQUIRED', error: `${tool} requires explicit approval.` });
  }

  const canonical = BRIDGE_TOOL_IDS.find(id => id.toLowerCase() === tool);
  try {
    if (canonical === 'listDirectory') return await listDirectoryTool(payload, context);
    if (canonical === 'readFile') return await readFileTool(payload, context);
    if (canonical === 'writeFile') return await writeFileTool(payload, context);
    if (canonical === 'runCommand') return await runCommandTool(payload, context);
    if (canonical === 'runTests') return await runTestsTool(payload, context);
    if (canonical === 'installDependency') return await installDependencyTool(payload, context);
    if (canonical === 'git') return await gitTool(payload, context);
  } catch (error) {
    return toolResult(false, '', { blockerCode: error?.blockerCode || 'TOOL_FAILED', error: errorMessage(error) });
  }
  return toolResult(false, '', { blockerCode: 'UNKNOWN_TOOL', error: 'Tool has no implementation.' });
}

async function serveStatic(res, pathname, staticDir) {
  const requested = decodeURIComponent(pathname || '/');
  let relative = requested === '/' ? 'index.html' : requested.replace(/^\/+/, '');
  let target;
  try {
    target = resolveInside(staticDir, relative);
  } catch {
    sendJson(res, 403, { ok: false, error: 'Static path is outside the app directory.' });
    return;
  }
  let stats = await fs.stat(target.absolute).catch(() => null);
  if (stats?.isDirectory()) {
    target = resolveInside(staticDir, path.posix.join(relative.replace(/\/$/, ''), 'index.html'));
    stats = await fs.stat(target.absolute).catch(() => null);
  }
  if (!stats || !stats.isFile()) {
    sendJson(res, 404, { ok: false, error: 'File not found.' });
    return;
  }
  const body = await fs.readFile(target.absolute);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(target.absolute).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function createBridgeServer(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const staticDir = path.resolve(options.staticDir || path.join(path.dirname(fileURLToPath(import.meta.url)), 'pages-dist'));
  const token = String(options.token || process.env.THARIN_BRIDGE_TOKEN || crypto.randomBytes(24).toString('hex'));
  const capabilities = normalizeCapabilities(options.capabilities || DEFAULT_BRIDGE_CAPABILITIES);
  const approvals = new Map();
  let listening = null;

  function pruneApprovals() {
    const now = Date.now();
    for (const [key, entry] of approvals) {
      if (entry.expiresAt <= now) approvals.delete(key);
    }
  }

  function issueApproval(tool, input) {
    pruneApprovals();
    const id = crypto.randomBytes(24).toString('hex');
    approvals.set(id, {
      tool: String(tool || '').toLowerCase(),
      fingerprint: crypto.createHash('sha256').update(stableStringify(input)).digest('hex'),
      expiresAt: Date.now() + APPROVAL_TTL_MS,
    });
    return id;
  }

  function consumeApproval(tool, input, sessionToken) {
    pruneApprovals();
    const id = String(sessionToken || '');
    const entry = approvals.get(id);
    if (!entry) return false;
    approvals.delete(id);
    const fingerprint = crypto.createHash('sha256').update(stableStringify(input)).digest('hex');
    return entry.tool === String(tool || '').toLowerCase() && entry.fingerprint === fingerprint;
  }

  function isAuthorized(req) {
    const header = String(req.headers.authorization || '');
    return header.startsWith('Bearer ') && safeTokenEqual(header.slice(7).trim(), token);
  }

  const server = http.createServer(async (req, res) => {
    const host = String(req.headers.host || '');
    if (host && !HOST_PATTERN.test(host)) {
      sendJson(res, 403, { ok: false, error: 'Only localhost access is allowed.' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && ORIGIN_PATTERN.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${host || DEFAULT_HOST}`);
    const route = url.pathname;

    if (route === '/bridge/ping' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, version: VERSION, authRequired: true });
      return;
    }
    if (route.startsWith('/bridge/') && !isAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: 'A valid local bridge token is required.' });
      return;
    }
    if (route === '/bridge/status' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, version: VERSION, root, capabilities, approvalRequired: requiresBridgeApproval });
      return;
    }
    if (route === '/bridge/approve' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const tool = String(body.tool || '').toLowerCase();
        if (!capabilities.includes(tool) || !requiresBridgeApproval(tool)) {
          sendJson(res, 400, { ok: false, error: 'That tool does not require bridge approval.' });
          return;
        }
        const approvalToken = issueApproval(tool, body.input || {});
        sendJson(res, 200, { ok: true, sessionToken: approvalToken, expiresInSeconds: APPROVAL_TTL_MS / 1000 });
      } catch (error) {
        sendJson(res, 400, { ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (route === '/bridge/tool' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await executeBridgeTool(body.tool, body.input, {
          root,
          capabilities,
          res,
          sessionToken: body.sessionToken,
          consumeApproval,
        });
        sendJson(res, result.ok ? 200 : 403, result);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (route.startsWith('/bridge/')) {
      sendJson(res, 404, { ok: false, error: 'Unknown bridge route.' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }
    await serveStatic(res, route, staticDir);
  });

  async function listen(port = options.port ?? DEFAULT_PORT, host = options.host || DEFAULT_HOST) {
    if (listening) return listening;
    listening = await new Promise((resolve, reject) => {
      const onError = error => reject(error);
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        const actualPort = server.address().port;
        resolve({ host, port: actualPort, url: `http://${host}:${actualPort}` });
      });
    });
    return listening;
  }

  async function close() {
    if (!server.listening) return;
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    listening = null;
  }

  return { server, token, root, staticDir, capabilities, listen, close };
}

function parseCliArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      result[key] = true;
    } else {
      result[key] = next;
      index += 1;
    }
  }
  return result;
}

function runCli() {
  const current = process.argv[1] ? path.resolve(process.argv[1]) : '';
  if (!current || current !== fileURLToPath(import.meta.url)) return;
  const args = parseCliArgs(process.argv.slice(2));
  const bridge = createBridgeServer({
    root: args.root === true ? process.cwd() : (args.root || process.cwd()),
    staticDir: args.static === true ? undefined : args.static,
    port: args.port && args.port !== true ? Number(args.port) : DEFAULT_PORT,
    token: args.token === true ? undefined : args.token,
  });
  bridge.listen().then(address => {
    console.log(`${VERSION} ready`);
    console.log(`Open:  ${address.url}/`);
    console.log(`Root:  ${bridge.root}`);
    console.log(`Token: ${bridge.token}`);
    console.log('Enter this token in THARIN AI → Settings → Local Agent Bridge.');
    console.log('Press Ctrl+C to stop. The token changes on restart unless --token or THARIN_BRIDGE_TOKEN is set.');
  }).catch(error => {
    console.error(`Bridge failed to start: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
  const shutdown = () => {
    bridge.close().then(() => process.exit(0)).catch(() => process.exit(1));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

runCli();
