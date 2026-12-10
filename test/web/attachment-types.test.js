import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  base64Payload,
  attachmentFields,
  fileChipLabel,
  fileLabel,
  imageChipLabel,
  pastedFiles,
  sniffImageType,
  validateAttachments,
  wireFileName,
} from '../../src/web/js/lib/attachment-types.js';
import { LIMITS } from './helpers/limits.js';

const {
  maxImages: MAX_IMAGES,
  maxImageBytes: MAX_IMAGE_BYTES,
  maxFiles: MAX_FILES,
  fileExtensions: EXTENSIONS,
} = LIMITS;
const ACCEPTED_FILES = '.json, .yaml, .yml, .toml, .csv, .md or .txt';

/**
 * @param {string} type
 * @param {number} [size]
 * @param {string} [name]
 */
const file = (type, size = 1000, name = 'shot.png') => ({ name, type, size });

describe('imageChipLabel', () => {
  /** @type {Record<string, [import('../../src/web/js/lib/attachment-types.js').ImageInfo, string]>} */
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

describe('pastedFiles sources', () => {
  const pasted = file('image/png');
  const other = file('image/jpeg');

  /** @type {Record<string, [import('../../src/web/js/lib/attachment-types.js').TransferLike, unknown[]]>} */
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
    it(name, () => assert.deepEqual(pastedFiles(input, EXTENSIONS), want));
  }
});

describe('pastedFiles', () => {
  it('keeps images and text files of an accepted extension, and leaves plain text pastes alone', () => {
    const png = file('image/png');
    const yaml = file('', 10, 'CI.YAML');
    const json = file('application/json', 10, 'a.json');
    const files = [file('application/pdf'), png, file('application/rtf', 10, 'a.rtf'), yaml, json];
    assert.deepEqual(pastedFiles({ files }, EXTENSIONS), [png, yaml, json]);
    assert.deepEqual(pastedFiles({ files }, []), [png]);
    assert.deepEqual(
      pastedFiles({ items: [{ kind: 'string', getAsFile: () => null }] }, EXTENSIONS),
      [],
    );
  });
});

describe('validateAttachments', () => {
  const limits = LIMITS;
  const png = file('image/png');
  const names = (/** @type {{name: string}[]} */ files) => files.map((item) => item.name);

  /** @type {Record<string, {attached?: ReturnType<typeof file>[], incoming: ReturnType<typeof file>[], accepted: string[], problem: string|null}>} */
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
      problem: `logo.svg is not a PNG, JPEG, GIF or WebP image, nor a ${ACCEPTED_FILES} file`,
    },
    'rejects a non image': {
      incoming: [file('application/pdf', 10, 'notes.pdf')],
      accepted: [],
      problem: `notes.pdf is not a PNG, JPEG, GIF or WebP image, nor a ${ACCEPTED_FILES} file`,
    },
    'accepts text files by extension, whatever their case': {
      incoming: ['a.json', 'b.YAML', 'c.yml', 'd.toml'].map((name) => file('', 10, name)),
      accepted: ['a.json', 'b.YAML', 'c.yml', 'd.toml'],
      problem: null,
    },
    'accepts csv, markdown and plain text files': {
      incoming: ['e.CSV', 'f.md', 'g.txt'].map((name) => file('', 10, name)),
      accepted: ['e.CSV', 'f.md', 'g.txt'],
      problem: null,
    },
    'rejects an empty text file': {
      incoming: [file('', 0, 'empty.json')],
      accepted: [],
      problem: 'empty.json is empty',
    },
    'accepts a text file at its own size limit': {
      incoming: [file('', LIMITS.maxFileBytes, 'edge.json')],
      accepted: ['edge.json'],
      problem: null,
    },
    'rejects a text file one byte over its size limit': {
      incoming: [file('', LIMITS.maxFileBytes + 1, 'big.json')],
      accepted: [],
      problem: 'big.json is larger than 256 KB',
    },
    'caps the files apart from the images': {
      attached: Array.from({ length: MAX_IMAGES }, () => png),
      incoming: Array.from({ length: MAX_FILES + 1 }, (_slot, index) =>
        file('', 10, `${index}.yml`),
      ),
      accepted: ['0.yml', '1.yml', '2.yml', '3.yml'],
      problem: `At most ${MAX_FILES} files per message`,
    },
    'reports both caps': {
      attached: [...Array(MAX_IMAGES).fill(png), ...Array(MAX_FILES).fill(file('', 1, 'a.json'))],
      incoming: [png, file('', 1, 'b.json')],
      accepted: [],
      problem: `At most ${MAX_IMAGES} images per message (+1 more)`,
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
      attached: Array(MAX_IMAGES - 1).fill(png),
      incoming: [file('image/png', 10, 'a'), file('image/png', 10, 'b')],
      accepted: ['a'],
      problem: `At most ${MAX_IMAGES} images per message`,
    },
    'rejects everything when the draft is full': {
      attached: Array(MAX_IMAGES).fill(png),
      incoming: [png],
      accepted: [],
      problem: `At most ${MAX_IMAGES} images per message`,
    },
    'keeps the good files and summarizes the rest': {
      incoming: [file('application/pdf', 10, 'a.pdf'), png, file('image/bmp', 10, 'b.bmp')],
      accepted: ['shot.png'],
      problem: `a.pdf is not a PNG, JPEG, GIF or WebP image, nor a ${ACCEPTED_FILES} file (+1 more)`,
    },
    'names are made safe to display': {
      incoming: [file('application/pdf', 10, 'a‮b\n.pdf')],
      accepted: [],
      problem: `a⟨U+202E⟩b .pdf is not a PNG, JPEG, GIF or WebP image, nor a ${ACCEPTED_FILES} file`,
    },
    'nothing incoming': { incoming: [], accepted: [], problem: null },
  };
  for (const [name, { attached = [], incoming, accepted, problem }] of Object.entries(cases)) {
    it(name, () => {
      const result = validateAttachments(attached, incoming, limits);
      assert.deepEqual(names(result.accepted), accepted);
      assert.equal(result.problem, problem);
    });
  }
});

describe('fileChipLabel', () => {
  it('shows the name and the size', () => {
    assert.equal(fileChipLabel({ name: 'ci.yml', bytes: 2048 }), 'ci.yml · 2 KB');
    assert.equal(fileChipLabel({ name: 'a\u202e.json', bytes: 5 }), 'a⟨U+202E⟩.json · 5 B');
  });
});

describe('wireFileName', () => {
  const cases = {
    'a plain name': ['config.json', 'config.json'],
    'quotes and brackets': ['a"<b>.json', 'a__b_.json'],
    slashes: ['a/b\\c.yml', 'a_b_c.yml'],
    'control and format characters': ['a\nb\u202e.yaml', 'a_b_.yaml'],
    unicode: ['données.json', 'données.json'],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.equal(wireFileName(input), want));
  }
});

describe('attachmentFields', () => {
  const image = { mediaType: /** @type {const} */ ('image/png'), data: 'QUJD' };
  const json = { name: 'a.json', text: '{}' };
  /** @type {Record<string, [import('../../src/protocol.js').Attachment[], object]>} */
  const cases = {
    nothing: [[], {}],
    'an image': [[image], { images: [image] }],
    'a file': [[json], { files: [json] }],
    'both, split by kind': [[json, image], { images: [image], files: [json] }],
  };
  for (const [name, [input, want]] of Object.entries(cases)) {
    it(name, () => assert.deepEqual(attachmentFields(input), want));
  }
});

describe('fileLabel', () => {
  const cases = new Map([
    ['shot.png', 'shot.png'],
    ['', 'File'],
    ['   ', 'File'],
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

describe('validateAttachments with the limits the server announced', () => {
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
      problem: `c.gif is not a PNG or JPEG image, nor a ${ACCEPTED_FILES} file`,
    },
    'a single accepted type': {
      limits: { imageMediaTypes: ['image/png'] },
      incoming: [jpeg],
      accepted: [],
      problem: `b.jpg is not a PNG image, nor a ${ACCEPTED_FILES} file`,
    },
    'a lower size limit': {
      limits: { maxImageBytes: 5 },
      incoming: [png],
      accepted: [],
      problem: 'a.png is larger than 5 B',
    },
    'a single text extension': {
      limits: { fileExtensions: ['.json'] },
      incoming: [file('', 10, 'a.yaml')],
      accepted: [],
      problem: 'a.yaml is not a PNG, JPEG, GIF or WebP image, nor a .json file',
    },
    'a lower file count': {
      limits: { maxFiles: 1 },
      incoming: [file('', 10, 'a.json'), file('', 10, 'b.json')],
      accepted: ['a.json'],
      problem: 'At most 1 file per message',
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
      const result = validateAttachments([], incoming, { ...LIMITS, ...limits });
      assert.deepEqual(
        result.accepted.map((item) => item.name),
        accepted,
      );
      assert.equal(result.problem, problem);
    });
  }
});
