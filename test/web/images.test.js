import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  base64Payload,
  fileLabel,
  imageChipLabel,
  pastedImages,
  sniffImageType,
  validateImages,
} from '../../src/web/js/lib/images.js';
import { LIMITS } from './helpers/limits.js';

const { maxImages: MAX_IMAGES, maxImageBytes: MAX_IMAGE_BYTES } = LIMITS;

/**
 * @param {string} type
 * @param {number} [size]
 * @param {string} [name]
 */
const file = (type, size = 1000, name = 'shot.png') => ({ name, type, size });

describe('imageChipLabel', () => {
  /** @type {Record<string, [import('../../src/web/js/lib/images.js').ImageInfo, string]>} */
  const cases = {
    megabytes: [{ mediaType: 'image/png', bytes: 1.2 * 1024 * 1024 }, 'image · PNG · 1.2 MB'],
    kilobytes: [{ mediaType: 'image/jpeg', bytes: 340 * 1024 }, 'image · JPEG · 340 KB'],
    bytes: [{ mediaType: 'image/gif', bytes: 812 }, 'image · GIF · 812 B'],
    webp: [{ mediaType: 'image/webp', bytes: 2048 }, 'image · WebP · 2 KB'],
    'an unknown type is named by its subtype': [
      { mediaType: 'image/avif', bytes: 10 },
      'image · AVIF · 10 B',
    ],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(imageChipLabel(input), want));
  }
});

describe('pastedImages sources', () => {
  const pasted = file('image/png');
  const other = file('image/jpeg');

  /** @type {Record<string, [import('../../src/web/js/lib/images.js').TransferLike, unknown[]]>} */
  const cases = {
    'reads file items': [
      {
        items: [
          { kind: 'string', getAsFile: () => null },
          { kind: 'file', getAsFile: () => pasted },
        ],
        files: [other],
      },
      [pasted],
    ],
    'skips file items without a file': [
      { items: [{ kind: 'file', getAsFile: () => null }], files: [other] },
      [other],
    ],
    'falls back to files without items': [{ files: [other] }, [other]],
    'empty transfer': [{}, []],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(pastedImages(input), want));
  }
});

describe('pastedImages', () => {
  it('keeps only image files and leaves plain text pastes alone', () => {
    const png = file('image/png');
    const files = [file('application/pdf'), png, file('text/plain')];
    assert.deepEqual(pastedImages({ files }), [png]);
    assert.deepEqual(pastedImages({ items: [{ kind: 'string', getAsFile: () => null }] }), []);
  });
});

describe('validateImages', () => {
  const limits = LIMITS;
  const png = file('image/png');
  const names = (/** @type {{name: string}[]} */ files) => files.map((item) => item.name);

  /** @type {Record<string, {attached?: number, incoming: ReturnType<typeof file>[], accepted: string[], problem: string|null}>} */
  const cases = {
    'accepts every supported type': {
      incoming: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].map((type, index) =>
        file(type, 10, `${index}`),
      ),
      accepted: ['0', '1', '2', '3'],
      problem: null,
    },
    'rejects an unsupported type': {
      incoming: [file('image/svg+xml', 10, 'logo.svg')],
      accepted: [],
      problem: 'logo.svg is not a PNG, JPEG, GIF or WebP image',
    },
    'rejects a non image': {
      incoming: [file('application/pdf', 10, 'notes.pdf')],
      accepted: [],
      problem: 'notes.pdf is not a PNG, JPEG, GIF or WebP image',
    },
    'rejects an empty file': {
      incoming: [file('image/png', 0, 'blank.png')],
      accepted: [],
      problem: 'blank.png is empty',
    },
    'accepts exactly the size limit': {
      incoming: [file('image/png', MAX_IMAGE_BYTES, 'edge.png')],
      accepted: ['edge.png'],
      problem: null,
    },
    'rejects one byte over the size limit': {
      incoming: [file('image/png', MAX_IMAGE_BYTES + 1, 'big.png')],
      accepted: [],
      problem: 'big.png is larger than 5 MB',
    },
    'rejects a far larger file': {
      incoming: [file('image/png', 7.5 * 1024 * 1024, 'huge.png')],
      accepted: [],
      problem: 'huge.png is larger than 5 MB',
    },
    'caps the count and reports it once': {
      incoming: Array.from({ length: MAX_IMAGES + 2 }, (_slot, index) =>
        file('image/png', 10, `${index}`),
      ),
      accepted: ['0', '1', '2', '3'],
      problem: `At most ${MAX_IMAGES} images per message`,
    },
    'counts images already attached': {
      attached: MAX_IMAGES - 1,
      incoming: [file('image/png', 10, 'a'), file('image/png', 10, 'b')],
      accepted: ['a'],
      problem: `At most ${MAX_IMAGES} images per message`,
    },
    'rejects everything when the draft is full': {
      attached: MAX_IMAGES,
      incoming: [png],
      accepted: [],
      problem: `At most ${MAX_IMAGES} images per message`,
    },
    'keeps the good files and summarizes the rest': {
      incoming: [file('application/pdf', 10, 'a.pdf'), png, file('image/bmp', 10, 'b.bmp')],
      accepted: ['shot.png'],
      problem: 'a.pdf is not a PNG, JPEG, GIF or WebP image (+1 more)',
    },
    'names are made safe to display': {
      incoming: [file('application/pdf', 10, 'a‮b\n.pdf')],
      accepted: [],
      problem: 'a⟨U+202E⟩b .pdf is not a PNG, JPEG, GIF or WebP image',
    },
    'nothing incoming': { incoming: [], accepted: [], problem: null },
  };
  for (const [name, { attached = 0, incoming, accepted, problem }] of Object.entries(cases)) {
    it(name, () => {
      const result = validateImages(attached, incoming, limits);
      assert.deepEqual(names(result.accepted), accepted);
      assert.equal(result.problem, problem);
    });
  }
});

describe('fileLabel', () => {
  const cases = new Map([
    ['shot.png', 'shot.png'],
    ['', 'Image'],
    ['   ', 'Image'],
    ['x'.repeat(100), `${'x'.repeat(39)}…`],
  ]);
  for (const [input, want] of cases) {
    it(JSON.stringify(input.slice(0, 12)), () => assert.equal(fileLabel(input), want));
  }
});

describe('base64Payload', () => {
  const cases = new Map([
    ['data:image/png;base64,iVBORw0KGgo=', 'iVBORw0KGgo='],
    ['data:image/png;base64,', ''],
    ['data:image/webp;base64,AAA+/w==', 'AAA+/w=='],
  ]);
  for (const [input, want] of cases) {
    it(input, () => assert.equal(base64Payload(input), want));
  }
});

describe('sniffImageType', () => {
  /** @param {string} latin1 */
  const bytes = (latin1) => Uint8Array.from(latin1, (char) => char.charCodeAt(0));

  /** @type {Record<string, [Uint8Array, string|null]>} */
  const cases = {
    png: [bytes('\x89PNG\r\n\x1a\n\0\0\0\rIHDR'), 'image/png'],
    jpeg: [bytes('\xff\xd8\xff\xe0\0\x10JFIF\0\x01'), 'image/jpeg'],
    gif87a: [bytes('GIF87a\x01\0\x01\0\0\0'), 'image/gif'],
    gif89a: [bytes('GIF89a\x01\0\x01\0\0\0'), 'image/gif'],
    webp: [bytes('RIFF\x24\x08\0\0WEBPVP8 '), 'image/webp'],
    'a RIFF file that is not WebP': [bytes('RIFF\x24\x08\0\0WAVEfmt '), null],
    'a PNG signature cut short': [bytes('\x89PNG\r\n\x1a'), null],
    'a GIF with an unknown version': [bytes('GIF88a\x01\0\x01\0\0\0'), null],
    text: [bytes('<svg xmlns="http'), null],
    pdf: [bytes('%PDF-1.7\n'), null],
    empty: [new Uint8Array(0), null],
    'a PNG signature after the first bytes': [bytes('xx\x89PNG\r\n\x1a\n'), null],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(sniffImageType(input), want));
  }

  it('reads no more than the leading bytes', () => {
    const long = new Uint8Array(1_000_000);
    long.set(bytes('\xff\xd8\xff'));
    assert.equal(sniffImageType(long), 'image/jpeg');
  });
});

describe('validateImages with the limits the server announced', () => {
  const png = file('image/png', 10, 'a.png');
  const jpeg = file('image/jpeg', 10, 'b.jpg');
  const gif = file('image/gif', 10, 'c.gif');

  /** @type {Record<string, {limits: Partial<typeof LIMITS>, incoming: ReturnType<typeof file>[], accepted: string[], problem: string|null}>} */
  const cases = {
    'a lower image count': {
      limits: { maxImages: 2 },
      incoming: [png, jpeg, gif],
      accepted: ['a.png', 'b.jpg'],
      problem: 'At most 2 images per message',
    },
    'a limit of one image': {
      limits: { maxImages: 1 },
      incoming: [png, jpeg],
      accepted: ['a.png'],
      problem: 'At most 1 image per message',
    },
    'a type the server does not take is refused and the rest are named': {
      limits: { imageMediaTypes: ['image/png', 'image/jpeg'] },
      incoming: [png, gif],
      accepted: ['a.png'],
      problem: 'c.gif is not a PNG or JPEG image',
    },
    'a single accepted type': {
      limits: { imageMediaTypes: ['image/png'] },
      incoming: [jpeg],
      accepted: [],
      problem: 'b.jpg is not a PNG image',
    },
    'a lower size limit': {
      limits: { maxImageBytes: 5 },
      incoming: [png],
      accepted: [],
      problem: 'a.png is larger than 5 B',
    },
    'a size limit in kilobytes': {
      limits: { maxImageBytes: 100 * 1024 },
      incoming: [file('image/png', 100 * 1024 + 1, 'big.png')],
      accepted: [],
      problem: 'big.png is larger than 100 KB',
    },
  };
  for (const [name, { limits, incoming, accepted, problem }] of Object.entries(cases)) {
    it(name, () => {
      const result = validateImages(0, incoming, { ...LIMITS, ...limits });
      assert.deepEqual(
        result.accepted.map((item) => item.name),
        accepted,
      );
      assert.equal(result.problem, problem);
    });
  }
});
