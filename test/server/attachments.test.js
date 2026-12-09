import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attachmentMeta,
  parseFileBlock,
  payloadBytes,
  toContent,
} from '../../src/server/attachments.js';
import { attachment, imageBytes } from '../helpers/images.js';

const png = attachment('image/png');
const imageBlock = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: png.data },
};
const config = { name: 'config.yaml', text: 'a: 1\n' };
const configBlock = {
  type: 'text',
  text: '<attached-file name="config.yaml">\na: 1\n\n</attached-file>',
};

test('content puts images first, then the typed text, then the files', () => {
  const cases = {
    'text alone': { text: 'hi', attachments: [], expected: 'hi' },
    'text and an image': {
      text: 'hi',
      attachments: [png],
      expected: [imageBlock, { type: 'text', text: 'hi' }],
    },
    'an image alone': { text: '', attachments: [png], expected: [imageBlock] },
    'blank text and two images': {
      text: '  \n',
      attachments: [png, png],
      expected: [imageBlock, imageBlock],
    },
    'text and a file': {
      text: 'hi',
      attachments: [config],
      expected: [{ type: 'text', text: 'hi' }, configBlock],
    },
    'a file alone': { text: ' ', attachments: [config], expected: [configBlock] },
    'every kind': {
      text: 'hi',
      attachments: [config, png],
      expected: [imageBlock, { type: 'text', text: 'hi' }, configBlock],
    },
  };
  for (const [name, { text, attachments, expected }] of Object.entries(cases)) {
    assert.deepEqual(toContent(text, attachments), expected, name);
  }
});

test('a file block reads back as the name and the size of the file', () => {
  const cases = {
    'a block of toContent': {
      text: configBlock.text,
      expected: { name: 'config.yaml', bytes: 5 },
    },
    'an empty file': {
      text: '<attached-file name="e.json">\n\n</attached-file>',
      expected: { name: 'e.json', bytes: 0 },
    },
    'a file holding a closing tag': {
      text: '<attached-file name="x.yml">\n</attached-file>\nmore\n</attached-file>',
      expected: { name: 'x.yml', bytes: 21 },
    },
    'multi byte text': {
      text: '<attached-file name="é.json">\n"é"\n</attached-file>',
      expected: { name: 'é.json', bytes: 4 },
    },
    'typed text': { text: 'hello', expected: null },
    'text before the block': { text: `hi ${configBlock.text}`, expected: null },
    'text after the block': { text: `${configBlock.text} hi`, expected: null },
    'a quote in the name': {
      text: '<attached-file name="a"b.json">\nx\n</attached-file>',
      expected: null,
    },
  };
  for (const [name, { text, expected }] of Object.entries(cases)) {
    assert.deepEqual(parseFileBlock(text), expected, name);
  }
});

test('metadata lists only the kinds a message carries', () => {
  const imageMeta = { mediaType: 'image/png', bytes: imageBytes().length };
  const cases = {
    nothing: { attachments: [], expected: {} },
    'an image': { attachments: [png], expected: { images: [imageMeta] } },
    'a file': { attachments: [config], expected: { files: [{ name: 'config.yaml', bytes: 5 }] } },
    both: {
      attachments: [config, png],
      expected: { images: [imageMeta], files: [{ name: 'config.yaml', bytes: 5 }] },
    },
  };
  for (const [name, { attachments, expected }] of Object.entries(cases)) {
    assert.deepEqual(attachmentMeta(attachments), expected, name);
  }
});

test('the payload counts the text, the base64 of images and the UTF-8 of files', () => {
  const file = { name: 'a.json', text: '"é"' };
  assert.equal(payloadBytes('hé', [png, file]), 3 + png.data.length + 4);
});
