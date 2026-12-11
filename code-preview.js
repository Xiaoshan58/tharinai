export function extractCodeFiles(markdownText) {
  const files = [];
  const regex = /(?:###\s*File:\s*([^\n\r`]+)\s*)?```([a-zA-Z0-9_\-\+\.]*)\r?\n([\s\S]*?)```/g;
  let match;

  while ((match = regex.exec(markdownText)) !== null) {
    const lang = (match[2] || '').toLowerCase();
    if (lang === 'ui-architecture') continue;
    const extensions = { js: 'js', javascript: 'js', jsx: 'jsx', ts: 'ts', typescript: 'ts', tsx: 'tsx', html: 'html', css: 'css', json: 'json', py: 'py' };
    const name = match[1] ? match[1].trim() : `file_${files.length + 1}.${extensions[lang] || 'txt'}`;
    files.push({ name, content: match[3] });
  }
  return files;
}

export function findPreviewEntry(files) {
  const html = files.filter(file => /\.html?$/i.test(file.name));
  return html.find(file => /(?:^|[\\/])index\.html?$/i.test(file.name)) || html[0] || null;
}

export function runPreview(files, entryName, bundle) {
  const origin = 'https://preview.invalid/';
  const normalize = name => new URL(name.replace(/\\/g, '/'), origin).pathname;
  const entries = new Map(files.map(file => [normalize(file.name), file.content]));
  const entryPath = normalize(entryName);
  const doc = new DOMParser().parseFromString(entries.get(entryPath), 'text/html');
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
  const meta = doc.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = policy;
  doc.head.prepend(meta);
  doc.querySelectorAll('base').forEach(element => element.remove());

  if (bundle) {
    const errorHandler = doc.createElement('script');
    errorHandler.textContent = `window.addEventListener('error', function (event) { var message = document.createElement('pre'); message.textContent = 'Preview error: ' + event.message; message.style.cssText = 'padding:12px;color:#b91c1c;white-space:pre-wrap'; document.body.appendChild(message); });`;
    meta.after(errorHandler);
    if (bundle.css) {
      const style = doc.createElement('style');
      style.textContent = bundle.css.replace(/<\/style/gi, '<\\/style');
      doc.head.appendChild(style);
    }
    const script = doc.createElement('script');
    script.textContent = bundle.js.replace(/<\/script/gi, '<\\/script');
    const entryScript = bundle.replaceModule && [...doc.querySelectorAll('script')].find(element => element.type.trim().toLowerCase() === 'module');
    if (entryScript) entryScript.replaceWith(script);
    else doc.body.appendChild(script);
  }

  function localFile(reference) {
    try {
      const url = new URL(reference, origin + entryPath.slice(1));
      return url.origin === new URL(origin).origin ? entries.get(url.pathname) : undefined;
    } catch {
      return undefined;
    }
  }

  doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach(link => {
    const content = localFile(link.getAttribute('href'));
    if (content === undefined) return;
    const style = doc.createElement('style');
    if (link.hasAttribute('media')) style.setAttribute('media', link.getAttribute('media'));
    style.textContent = content.replace(/<\/style/gi, '<\\/style');
    link.replaceWith(style);
  });
  doc.querySelectorAll('script[src]').forEach(script => {
    const content = localFile(script.getAttribute('src'));
    if (content === undefined || script.type.trim().toLowerCase() === 'module') return;
    script.removeAttribute('src');
    script.removeAttribute('integrity');
    script.textContent = content.replace(/<\/script/gi, '<\\/script');
  });

  const output = '<!doctype html>\n' + doc.documentElement.outerHTML;
  document.open();
  document.write(output);
  document.close();
}

export function createPreviewDocument(files, bundle = null) {
  const entry = findPreviewEntry(files);
  if (!entry) throw new Error('No HTML file is available to preview.');
  const data = JSON.stringify([files, entry.name, bundle]).replace(/</g, '\\u003c');
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script>setTimeout(() => (${runPreview.toString()})(...${data}), 0);</script>`;
}
