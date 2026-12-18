import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { THEMES_CSS, loadThemes } from '../../src/server/themes.js';
import { makeTmpDir } from '../helpers/tmp.js';

const WEB_ROOT = fileURLToPath(new URL('../../src/web/', import.meta.url));

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string | object>} files paths under themes, objects written as JSON
 * @returns {Promise<string>} the web root
 */
async function webRootWith(t, files) {
  const root = await makeTmpDir(t);
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, 'themes', path);
    await mkdir(join(absolute, '..'), { recursive: true });
    await writeFile(absolute, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

/**
 * @param {Awaited<ReturnType<typeof loadThemes>>} loaded
 * @returns {string}
 */
const cssOf = (loaded) => String(loaded.files.get(THEMES_CSS)?.body);

describe('loadThemes', () => {
  it('loads every theme shipped under src/web/themes', async () => {
    const loaded = await loadThemes(WEB_ROOT);
    const folders = (await readdir(join(WEB_ROOT, 'themes')))
      .filter((name) => !name.startsWith('.'))
      .sort();
    assert.deepEqual(loaded.themes.map((theme) => theme.id).sort(), folders);
    for (const folder of folders) {
      assert.ok(cssOf(loaded).includes(`:root[data-theme='${folder}'] {`), folder);
    }
    assert.equal(loaded.files.get(THEMES_CSS)?.type, 'text/css; charset=utf-8');
  });

  // Keyframes are global, so a theme can use those of another one, and loses them silently with it
  it('finds keyframes for every animation of the shipped themes', async () => {
    const css = cssOf(await loadThemes(WEB_ROOT));
    const styles = await readFile(join(WEB_ROOT, 'styles.css'), 'utf8');
    const defined = new Set(
      [...`${css}\n${styles}`.matchAll(/@keyframes ([\w-]+)/g)].map((match) => match[1]),
    );
    for (const [, value] of css.matchAll(/\banimation(?:-name)?: ([^;]+);/g)) {
      // Parentheses hold timings and their commas, never a name
      let bare = value;
      while (/\([^()]*\)/.test(bare)) {
        bare = bare.replace(/\([^()]*\)/g, '');
      }
      for (const layer of bare.split(',')) {
        const words = layer.trim().split(/\s+/);
        assert.ok(words.includes('none') || words.some((word) => defined.has(word)), value);
      }
    }
  });

  it('serves an empty stylesheet when there is no themes folder', async (t) => {
    const loaded = await loadThemes(await makeTmpDir(t));
    assert.deepEqual(loaded.themes, []);
    assert.deepEqual([...loaded.files.keys()], [THEMES_CSS]);
    assert.equal(cssOf(loaded), '\n');
  });

  it('skips dot files such as .DS_Store, and does not serve them', async (t) => {
    const root = await webRootWith(t, {
      '.DS_Store': 'x',
      'neon/theme.json': { label: 'Neon' },
      'neon/.DS_Store': 'x',
    });
    const loaded = await loadThemes(root);
    assert.deepEqual(
      loaded.themes.map((theme) => theme.id),
      ['neon'],
    );
    assert.deepEqual([...loaded.files.keys()], [THEMES_CSS]);
  });

  it('builds the stylesheet, the list by label and the SVG files of each theme', async (t) => {
    const root = await webRootWith(t, {
      'neon/theme.json': {
        label: 'Neon',
        productName: 'NEON',
        greeting: 'Hi',
        themeColor: '#101010',
        wakeWord: 'Neo',
        wakeReplies: ['Follow the white rabbit.'],
        style: {
          '--bg': '#101010',
          '.topbar': { background: ['url(/themes/neon/glow.svg)', 'var(--bg)'] },
          '@media (prefers-reduced-motion: reduce)': { 'body::before': { animation: 'none' } },
        },
        keyframes: { 'neon-pulse': { '50%': { opacity: '0.5' } } },
      },
      'neon/glow.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'autumn/theme.json': { label: 'Autumn' },
    });
    const loaded = await loadThemes(root);
    assert.deepEqual(loaded.themes, [
      {
        id: 'autumn',
        label: 'Autumn',
        productName: null,
        greeting: null,
        themeColor: null,
        wakeWord: null,
        wakeReplies: [],
      },
      {
        id: 'neon',
        label: 'Neon',
        productName: 'NEON',
        greeting: 'Hi',
        themeColor: '#101010',
        wakeWord: 'Neo',
        wakeReplies: ['Follow the white rabbit.'],
      },
    ]);
    assert.equal(
      cssOf(loaded),
      [
        ":root[data-theme='autumn'] {",
        '}',
        ":root[data-theme='neon'] {",
        '  --bg: #101010;',
        '  .topbar {',
        '    background: url(/themes/neon/glow.svg), var(--bg);',
        '  }',
        '  @media (prefers-reduced-motion: reduce) {',
        '    body::before {',
        '      animation: none;',
        '    }',
        '  }',
        '}',
        '@keyframes neon-pulse {',
        '  50% {',
        '    opacity: 0.5;',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    assert.equal(loaded.files.get('/themes/neon/glow.svg')?.type, 'image/svg+xml');
  });

  it('accepts balanced quotes, parentheses and brackets', async (t) => {
    const root = await webRootWith(t, {
      'neon/theme.json': {
        label: 'Neon',
        style: { 'a[title=")"]': { content: '"(" attr(x)', background: "url('a)b')" } },
      },
    });
    assert.match(cssOf(await loadThemes(root)), /content: "\(" attr\(x\);/);
  });

  const broken = {
    'a folder named default': { 'default/theme.json': { label: 'Default' } },
    'an uppercase folder': { 'Neon/theme.json': { label: 'Neon' } },
    'a file next to the folders': { 'neon.json': '{}' },
    'a folder without theme.json': { 'neon/glow.svg': '<svg/>' },
    'a file that is not SVG': { 'neon/theme.json': { label: 'Neon' }, 'neon/glow.png': 'x' },
    'theme.json that is not JSON': { 'neon/theme.json': '{' },
    'a missing label': { 'neon/theme.json': {} },
    'an unknown field': { 'neon/theme.json': { label: 'Neon', colors: {} } },
    'a theme color that is not #rrggbb': {
      'neon/theme.json': { label: 'Neon', themeColor: 'red' },
    },
    'a wake word with a space': {
      'neon/theme.json': { label: 'Neon', wakeWord: 'hey neo' },
    },
    'a wake word of one letter': { 'neon/theme.json': { label: 'Neon', wakeWord: 'n' } },
    'wake replies without a wake word': {
      'neon/theme.json': { label: 'Neon', wakeReplies: ['Hi'] },
    },
    'wake replies that are a string': {
      'neon/theme.json': { label: 'Neon', wakeWord: 'Neo', wakeReplies: 'Hi' },
    },
    'an empty list of wake replies': {
      'neon/theme.json': { label: 'Neon', wakeWord: 'Neo', wakeReplies: [] },
    },
    'a blank wake reply': {
      'neon/theme.json': { label: 'Neon', wakeWord: 'Neo', wakeReplies: ['Hi', ' '] },
    },
    'a value that closes its rule': {
      'neon/theme.json': { label: 'Neon', style: { color: 'red; } body { color: blue' } },
    },
    'a value that opens a comment': {
      'neon/theme.json': { label: 'Neon', style: { color: 'red /*' } },
    },
    'a value with an unclosed parenthesis': {
      'neon/theme.json': { label: 'Neon', style: { background: 'url(x' } },
    },
    'a value with an unclosed bracket': {
      'neon/theme.json': { label: 'Neon', style: { content: 'attr(x' } },
    },
    'a value with an unclosed quote': {
      'neon/theme.json': { label: 'Neon', style: { content: '"x' } },
    },
    'a value with crossed brackets': {
      'neon/theme.json': { label: 'Neon', style: { content: '([)]' } },
    },
    'a selector with an unclosed bracket': {
      'neon/theme.json': { label: 'Neon', style: { 'a[href': { color: 'red' } } },
    },
    'a selector with an unclosed quote': {
      'neon/theme.json': { label: 'Neon', style: { 'a[title="x]': { color: 'red' } } },
    },
    'a value that is a number': { 'neon/theme.json': { label: 'Neon', style: { opacity: 1 } } },
    'a selector with a brace': {
      'neon/theme.json': { label: 'Neon', style: { 'a{': { color: 'red' } } },
    },
    'an @import rule': {
      'neon/theme.json': { label: 'Neon', style: { '@import url(x.css)': {} } },
    },
    'a property name with a space': {
      'neon/theme.json': { label: 'Neon', style: { 'font size': '1px' } },
    },
    'keyframes defined by two themes': {
      'neon/theme.json': { label: 'Neon', keyframes: { pulse: { to: { opacity: '0' } } } },
      'snow/theme.json': { label: 'Snow', keyframes: { pulse: { to: { opacity: '1' } } } },
    },
  };
  for (const [name, files] of Object.entries(broken)) {
    it(`refuses ${name}`, async (t) => {
      await assert.rejects(loadThemes(await webRootWith(t, files)), /themes\//);
    });
  }
});
