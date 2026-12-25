import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GAME_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(GAME_DIR, 'src');
const OUT_DIR = path.join(GAME_DIR, 'dist');
const OUT_FILE = path.join(OUT_DIR, 'grid_survival.html');

/**
 * Scan ES module source from top-level to collect local relative imports
 * and strip import / export statements cleanly without touching string contents.
 */
function stripImportsAndExports(source, relPath) {
  const deps = [];
  const out = [];
  let i = 0;
  const n = source.length;
  let lineStart = true;

  const isWs = (ch) => ch === ' ' || ch === '\t' || ch === '\r';
  const isIdentChar = (ch) => /[A-Za-z0-9_$]/.test(ch);

  function skipString(quote) {
    const start = i;
    i++;
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        return source.slice(start, i);
      }
      i++;
    }
    throw new Error(`Unterminated string literal in ${relPath}`);
  }

  function skipTemplate() {
    const start = i;
    i++;
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        i++;
        return source.slice(start, i);
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < n && depth > 0) {
          const c = source[i];
          if (c === '\'' || c === '"') {
            skipString(c);
          } else if (c === '`') {
            skipTemplate();
          } else if (c === '/' && source[i + 1] === '/') {
            while (i < n && source[i] !== '\n') i++;
          } else if (c === '/' && source[i + 1] === '*') {
            i += 2;
            while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
            i += 2;
          } else {
            if (c === '{') depth++;
            else if (c === '}') depth--;
            i++;
          }
        }
        continue;
      }
      i++;
    }
    throw new Error(`Unterminated template literal in ${relPath}`);
  }

  function readStatementEnd(fromIdx) {
    let j = fromIdx;
    let brace = 0;
    let paren = 0;
    let bracket = 0;
    while (j < n) {
      const c = source[j];
      if (c === '\'' || c === '"') {
        const q = c;
        j++;
        while (j < n) {
          if (source[j] === '\\') j += 2;
          else if (source[j] === q) {
            j++;
            break;
          } else j++;
        }
        continue;
      }
      if (c === '/' && source[j + 1] === '/') {
        while (j < n && source[j] !== '\n') j++;
        continue;
      }
      if (c === '/' && source[j + 1] === '*') {
        j += 2;
        while (j < n && !(source[j] === '*' && source[j + 1] === '/')) j++;
        j += 2;
        continue;
      }
      if (c === '{') brace++;
      else if (c === '}') brace = Math.max(0, brace - 1);
      else if (c === '(') paren++;
      else if (c === ')') paren = Math.max(0, paren - 1);
      else if (c === '[') bracket++;
      else if (c === ']') bracket = Math.max(0, bracket - 1);
      else if (c === ';' && brace === 0 && paren === 0 && bracket === 0) {
        return j + 1;
      } else if (c === '\n' && brace === 0 && paren === 0 && bracket === 0) {
        // Check if previous non-space char looks like end of import specifier (quote)
        let k = j - 1;
        while (k > fromIdx && isWs(source[k])) k--;
        if (source[k] === '\'' || source[k] === '"') {
          return j + 1;
        }
      }
      j++;
    }
    return j;
  }

  let braceDepth = 0;

  while (i < n) {
    const ch = source[i];

    // Comments
    if (ch === '/' && source[i + 1] === '/') {
      const start = i;
      while (i < n && source[i] !== '\n') i++;
      out.push(source.slice(start, i));
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out.push(source.slice(start, i));
      continue;
    }

    // Strings & template literals
    if (ch === '\'' || ch === '"') {
      out.push(skipString(ch));
      lineStart = false;
      continue;
    }
    if (ch === '`') {
      out.push(skipTemplate());
      lineStart = false;
      continue;
    }

    // Top-level import / export keywords
    if (braceDepth === 0 && lineStart && isIdentChar(ch)) {
      let j = i;
      while (j < n && isIdentChar(source[j])) j++;
      const word = source.slice(i, j);

      if (word === 'import' && (isWs(source[j]) || source[j] === '{' || source[j] === '*' || source[j] === '\'' || source[j] === '"')) {
        const end = readStatementEnd(i);
        const stmt = source.slice(i, end);
        const match = stmt.match(/(?:from\s+|import\s+)(['"])([^'"]+)\1/);
        if (match) {
          deps.push(match[2]);
        }
        // Preserve newline count roughly for readable stack traces
        const newlines = stmt.match(/\n/g);
        if (newlines) out.push(newlines.join(''));
        i = end;
        lineStart = true;
        continue;
      }

      if (word === 'export' && (isWs(source[j]) || source[j] === '{')) {
        let k = j;
        while (k < n && (isWs(source[k]) || source[k] === '\n')) k++;
        const rest = source.slice(k);

        if (rest.startsWith('default')) {
          throw new Error(`Unsupported default export in ${relPath}; use named exports.`);
        }
        if (rest.startsWith('{') || rest.startsWith('*')) {
          const end = readStatementEnd(i);
          const stmt = source.slice(i, end);
          const reexportMatch = stmt.match(/from\s+(['"])([^'"]+)\1/);
          if (reexportMatch) {
            throw new Error(`Unsupported re-export in ${relPath}: ${stmt.trim()}`);
          }
          const newlines = stmt.match(/\n/g);
          if (newlines) out.push(newlines.join(''));
          i = end;
          lineStart = true;
          continue;
        }
        // Strip leading "export " from export const/let/var/function/async function/class
        i = k;
        lineStart = false;
        continue;
      }

      out.push(word);
      i = j;
      lineStart = false;
      continue;
    }

    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);

    if (ch === '\n') lineStart = true;
    else if (!isWs(ch)) lineStart = false;

    out.push(ch);
    i++;
  }

  return { deps, code: out.join('') };
}

/**
 * Extract top-level declared binding names to guarantee zero cross-module collisions.
 */
function findTopLevelBindings(code) {
  const names = [];
  const lines = code.split(/\r?\n/);
  let depth = 0;

  for (const line of lines) {
    if (depth === 0) {
      const m = line.match(/^(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (m) {
        names.push(m[1]);
      } else {
        const destructured = line.match(/^(?:const|let|var)\s+\{([^}]+)\}/);
        if (destructured) {
          for (const part of destructured[1].split(',')) {
            const alias = part.trim().split(':').pop().trim().split('=')[0].trim();
            if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(alias)) names.push(alias);
          }
        }
      }
    }

    // Rough brace depth update ignoring strings/comments
    let inStr = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inStr) {
        if (c === '\\') i++;
        else if (c === inStr) inStr = null;
        continue;
      }
      if (c === '/' && line[i + 1] === '/') break;
      if (c === '\'' || c === '"' || c === '`') {
        inStr = c;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') depth = Math.max(0, depth - 1);
    }
  }
  return names;
}

function build() {
  const entry = path.join(SRC_DIR, 'main.js');
  const visited = new Set();
  const visiting = new Set();
  const modules = [];

  function visit(filePath) {
    const abs = path.resolve(filePath);
    if (visited.has(abs)) return;
    if (visiting.has(abs)) {
      throw new Error(`Circular module dependency detected at ${abs}`);
    }
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing module file: ${abs}`);
    }

    visiting.add(abs);
    const rel = path.relative(GAME_DIR, abs);
    const raw = fs.readFileSync(abs, 'utf8');
    const { deps, code } = stripImportsAndExports(raw, rel);

    for (const dep of deps) {
      if (!dep.startsWith('.')) {
        throw new Error(`External import "${dep}" in ${rel} cannot be bundled offline.`);
      }
      const depPath = path.resolve(path.dirname(abs), dep);
      visit(depPath);
    }

    visiting.delete(abs);
    visited.add(abs);
    modules.push({ abs, rel, code });
  }

  visit(entry);

  // Check for top-level name collisions across modules
  const declared = new Map();
  for (const mod of modules) {
    const names = findTopLevelBindings(mod.code);
    for (const name of names) {
      if (declared.has(name)) {
        throw new Error(
          `Top-level identifier collision "${name}" between ${declared.get(name)} and ${mod.rel}`
        );
      }
      declared.set(name, mod.rel);
    }
  }

  const jsSections = modules.map(
    (m) => `/* ===== ${m.rel} ===== */\n${m.code.trim()}\n`
  );
  const bundledJs = `(function () {\n'use strict';\n\n${jsSections.join('\n')}\n})();\n`;

  // Ensure no stray ES import/export syntax leaked into output
  if (/^\s*(?:import|export)\b/m.test(bundledJs)) {
    throw new Error('Stray top-level import/export statement found in bundled output!');
  }

  // Validate syntax cleanly without executing
  new vm.Script(bundledJs, { filename: 'grid_survival.bundle.js' });

  let html = fs.readFileSync(path.join(GAME_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(GAME_DIR, 'styles.css'), 'utf8');

  // Remove external font CDN links so single-file bundle stays 100% offline/zero-network-error
  html = html.replace(/<link[^>]+fonts\.(?:googleapis|gstatic)\.com[^>]*>\s*/gi, '');

  // Inline stylesheet safely using replacer callback (avoids $-pattern bugs)
  const cssLinkRe = /<link\s+rel="stylesheet"\s+href="styles\.css"\s*\/?>/i;
  if (!cssLinkRe.test(html)) {
    throw new Error('Could not find <link rel="stylesheet" href="styles.css"> in index.html');
  }
  html = html.replace(cssLinkRe, () => `<style>\n${css}\n</style>`);

  // Inline script safely (escape </script inside JS just in case)
  const safeJs = bundledJs.replace(/<\/script/gi, '<\\/script');
  const scriptTagRe = /<script\s+type="module"\s+src="src\/main\.js"\s*><\/script>/i;
  if (!scriptTagRe.test(html)) {
    throw new Error('Could not find <script type="module" src="src/main.js"></script> in index.html');
  }
  html = html.replace(scriptTagRe, () => `<script>\n${safeJs}</script>`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, html, 'utf8');

  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(
    `[bundle] Built ${OUT_FILE} (${sizeKb} KB) from ${modules.length} modules: ${modules.map((m) => m.rel).join(', ')}`
  );
}

build();
