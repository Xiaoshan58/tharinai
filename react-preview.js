const ESBUILD_SCRIPT = 'https://unpkg.com/esbuild-wasm@0.25.0/lib/browser.min.js';
const ESBUILD_WASM = 'https://unpkg.com/esbuild-wasm@0.25.0/esbuild.wasm';
const ESBUILD_SCRIPT_INTEGRITY = 'sha384-dz4Qg4oV37XZrWuwc1/EIO+lpWD6HbW/UQelSf5ab3DL27UNRG1cqVgZiyoIRnpY';
const ESBUILD_WASM_SHA256 = 'kjA6KcnWBiCnVpJZObuw9ggA+h7tFKKfk7ij6TlKwLk=';
const CDN_ORIGIN = 'https://esm.sh';
const PROJECT_ORIGIN = 'https://preview.invalid';
let esbuildPromise;

function projectPath(name) {
  return new URL(name.replace(/\\/g, '/'), PROJECT_ORIGIN + '/').pathname;
}

function projectFiles(files) {
  return new Map(files.map(file => [projectPath(file.name), file.content]));
}

function resolveProjectPath(files, name, importer = '/') {
  const path = new URL(name, PROJECT_ORIGIN + importer).pathname;
  for (const suffix of ['', '.jsx', '.tsx', '.js', '.ts', '.json', '.css', '/index.jsx', '/index.tsx', '/index.js', '/index.ts']) {
    if (files.has(path + suffix)) return path + suffix;
  }
  throw new Error(`Missing project file: ${name} (imported from ${importer})`);
}

export function findReactEntry(files, htmlEntry) {
  const paths = projectFiles(files);
  if (htmlEntry) {
    const scripts = [...htmlEntry.content.matchAll(/<script\b([^>]*)>/gi)];
    const modules = scripts.filter(([, attributes]) => /\btype\s*=\s*(?:"module"|'module'|module(?:\s|$))/i.test(attributes));
    if (modules.length > 1) throw new Error('Multiple HTML module entry scripts are not supported.');
    for (const [, attributes] of modules) {
      const source = attributes.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
      if (!source) throw new Error('Inline module scripts are not supported. Put the entry script in a separate file.');
      return { path: resolveProjectPath(paths, source[1] || source[2] || source[3], projectPath(htmlEntry.name)), module: true };
    }
    if (!/\bid\s*=\s*(?:"root"|'root'|root(?:\s|>))/i.test(htmlEntry.content)) return null;
  }
  const candidates = ['/src/main.jsx', '/src/main.tsx', '/src/index.jsx', '/src/index.tsx',
    '/main.jsx', '/main.tsx', '/index.jsx', '/index.tsx',
    '/src/App.jsx', '/src/App.tsx', '/App.jsx', '/App.tsx'];
  const path = candidates.find(name => paths.has(name));
  if (!path) return null;
  return { path, module: false, component: /\/App\.[jt]sx$/i.test(path) };
}

function dependencyVersions(files) {
  const packageFile = files.find(file => /(?:^|[\\/])package\.json$/i.test(file.name));
  let manifest = {};
  if (packageFile) {
    try {
      manifest = JSON.parse(packageFile.content);
    } catch (error) {
      throw new Error(`Invalid package.json: ${error.message}`);
    }
  }
  const deps = { ...manifest.devDependencies, ...manifest.dependencies };
  const versions = {};
  for (const name of ['react', 'react-dom']) {
    const range = deps[name] || deps[name === 'react' ? 'react-dom' : 'react'] || '18.3.1';
    const match = typeof range === 'string' && range.match(/^[~^]?(\d+\.\d+\.\d+)$/);
    if (!match) throw new Error(`Unsupported ${name} version "${range}". Use an exact version, or a ^ or ~ range with a full version.`);
    versions[name] = match[1];
  }
  if (versions.react.split('.')[0] !== versions['react-dom'].split('.')[0]) {
    throw new Error('React and React DOM must have matching major versions.');
  }
  return versions;
}

export function createReactPlugin(files, versions) {
  const paths = projectFiles(files);
  return {
    name: 'preview-files',
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => {
        if (args.namespace === 'cdn' && (args.path.startsWith('.') || args.path.startsWith('/'))) {
          const url = new URL(args.path, args.importer);
          if (url.origin !== CDN_ORIGIN) throw new Error(`Unsupported external URL: ${url.origin}`);
          return { path: url.href, namespace: 'cdn' };
        }
        if (args.path.startsWith('.') || args.path.startsWith('/')) {
          return { path: resolveProjectPath(paths, args.path, args.importer || '/'), namespace: 'project' };
        }
        const supported = new Set(['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client']);
        if (!supported.has(args.path)) throw new Error(`Unsupported dependency "${args.path}". This preview currently supports React and React DOM only.`);
        const match = args.path.match(/^(react|react-dom)(\/.*)?$/);
        const url = `${CDN_ORIGIN}/${match[1]}@${versions[match[1]]}${match[2] || ''}?target=es2020&bundle&external=react,react-dom`;
        return { path: url, namespace: 'cdn' };
      });
      build.onLoad({ filter: /.*/, namespace: 'project' }, args => {
        const extension = args.path.split('.').pop().toLowerCase();
        const loaders = { js: 'jsx', jsx: 'jsx', ts: 'ts', tsx: 'tsx', css: 'css', json: 'json' };
        if (!loaders[extension]) throw new Error(`Unsupported project file type: ${args.path}`);
        return { contents: paths.get(args.path), loader: loaders[extension] };
      });
      build.onLoad({ filter: /.*/, namespace: 'cdn' }, async args => {
        const response = await fetch(args.path, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
        if (!response.ok) throw new Error(`Could not download React dependency (${response.status}): ${args.path}`);
        return { contents: await response.text(), loader: 'js' };
      });
    },
  };
}

async function loadEsbuild() {
  if (!esbuildPromise) {
    esbuildPromise = (async () => {
      if (!window.esbuild) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = ESBUILD_SCRIPT;
          script.integrity = ESBUILD_SCRIPT_INTEGRITY;
          script.crossOrigin = 'anonymous';
          script.onload = resolve;
          script.onerror = () => reject(new Error('Could not load the verified React build tool. Check your connection.'));
          document.head.appendChild(script);
        });
      }
      const response = await fetch(ESBUILD_WASM, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
      if (!response.ok) throw new Error(`Could not download the React build tool (${response.status}).`);
      const bytes = await response.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      if (btoa(String.fromCharCode(...digest)) !== ESBUILD_WASM_SHA256) throw new Error('React build tool failed its integrity check.');
      const wasmModule = await WebAssembly.compile(bytes);
      await window.esbuild.initialize({ wasmModule });
      return window.esbuild;
    })().catch(error => {
      esbuildPromise = null;
      throw error;
    });
  }
  return esbuildPromise;
}

export async function buildReactPreview(files, entry, esbuildLoader = loadEsbuild) {
  const versions = dependencyVersions(files);
  const buildFiles = [...files];
  let entryPath = entry.path;
  if (entry.component) {
    entryPath = '/__preview_entry__.jsx';
    buildFiles.push({
      name: entryPath,
      content: `import React from 'react'; import { createRoot } from 'react-dom/client'; import App from ${JSON.stringify('.' + entry.path)}; const root = document.getElementById('root'); if (!root) throw new Error('The preview needs an element with id=\"root\".'); createRoot(root).render(<App />);`,
    });
  }
  const esbuild = await esbuildLoader();
  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    outfile: 'preview.js',
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    jsx: 'automatic',
    plugins: [createReactPlugin(buildFiles, versions)],
    logLevel: 'silent',
  });
  const js = result.outputFiles.find(file => file.path.endsWith('.js'));
  if (!js) throw new Error('The React build did not produce JavaScript.');
  return { js: js.text, css: result.outputFiles.find(file => file.path.endsWith('.css'))?.text || '', replaceModule: entry.module };
}
