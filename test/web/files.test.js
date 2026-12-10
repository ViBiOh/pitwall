import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = fileURLToPath(new URL('../../src/web/', import.meta.url));
const ALLOWED_EXTENSIONS = new Set(['.html', '.css', '.js', '.svg', '.webmanifest']);

/**
 * @param {string} dir
 * @returns {string[]}
 */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** @type {string[]} */
const listed = JSON.parse(readFileSync(join(WEB_ROOT, 'files.json'), 'utf8'));
const onDisk = walk(WEB_ROOT)
  .map((path) => relative(WEB_ROOT, path))
  // The server finds the themes itself, see src/server/themes.js
  .filter((path) => path !== 'files.json' && !path.startsWith(`themes${sep}`));

describe('files.json', () => {
  it('lists only files that exist', () => {
    for (const path of listed) {
      assert.ok(existsSync(join(WEB_ROOT, path)), path);
    }
  });

  it('lists every file under src/web except itself', () => {
    assert.deepEqual([...listed].sort(), [...onDisk].sort());
  });

  it('has no duplicates and only servable extensions', () => {
    assert.equal(new Set(listed).size, listed.length);
    for (const path of listed) {
      assert.ok(ALLOWED_EXTENSIONS.has(path.slice(path.lastIndexOf('.'))), path);
    }
  });
});

describe('index.html', () => {
  const html = readFileSync(join(WEB_ROOT, 'index.html'), 'utf8');
  const preloaded = [...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)"/g)].map(
    (match) => match[1],
  );

  it('preloads every module that files.json lists, in the same order', () => {
    assert.deepEqual(
      preloaded,
      listed.filter((path) => path.endsWith('.js')),
    );
  });

  it('preloads no file that is not a listed module', () => {
    for (const path of preloaded) {
      assert.ok(listed.includes(path), path);
    }
  });

  it('starts the app from a module script that is also preloaded', () => {
    const entry = /<script type="module" src="\/([^"]+)"/.exec(html)?.[1];
    assert.equal(entry, 'js/main.js');
    assert.ok(preloaded.includes(entry));
  });
});

const VENDOR = `js${sep}vendor${sep}`;

describe('web sources', () => {
  // Vendored code keeps its upstream text; the vendor test below checks how it is loaded
  const sources = onDisk.filter((path) => path.endsWith('.js') && !path.startsWith(VENDOR));

  const forbidden = {
    innerHTML: /\binnerHTML\b/,
    outerHTML: /\bouterHTML\b/,
    insertAdjacentHTML: /\binsertAdjacentHTML\b/,
    'document.write': /document\.write/,
    eval: /\beval\(/,
    'new Function': /new Function\(/,
    'inline style attribute': /setAttribute\(\s*['"]style['"]/,
  };

  for (const [name, pattern] of Object.entries(forbidden)) {
    it(`never uses ${name}`, () => {
      for (const path of sources) {
        assert.ok(
          !pattern.test(readFileSync(join(WEB_ROOT, path), 'utf8')),
          `${path} uses ${name}`,
        );
      }
    });
  }

  it('keeps lib modules free of DOM and Node globals', () => {
    const banned = /\b(document|window|localStorage|sessionStorage|navigator|process|require)\b/;
    for (const path of sources.filter((source) => source.startsWith('js/lib/'))) {
      assert.ok(!banned.test(readFileSync(join(WEB_ROOT, path), 'utf8')), path);
    }
  });

  it('loads Prism with its automatic highlighting, the one path that writes HTML, turned off', () => {
    const prism = readFileSync(join(WEB_ROOT, 'js/vendor/prism.js'), 'utf8');
    const guard = prism.indexOf('window.Prism = { manual: true');
    assert.ok(guard !== -1);
    assert.ok(guard < prism.indexOf('var _self='));
    assert.ok(prism.trimEnd().endsWith('export default Prism;'));
  });

  it('serves a page with no inline script or style', () => {
    const html = readFileSync(join(WEB_ROOT, 'index.html'), 'utf8');
    assert.ok(!/<style/i.test(html));
    assert.ok(!/\sstyle=/i.test(html));
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html));
    assert.ok(!/\son\w+=/i.test(html));
  });
});
