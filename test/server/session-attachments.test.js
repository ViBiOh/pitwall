import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsOf, findEvent } from '../helpers/session-events.js';
import { attachment, imageBytes } from '../helpers/images.js';
import { setupManager } from '../helpers/manager.js';
import { startSession } from '../helpers/session.js';

/** @typedef {import('../../src/server/session.js').LiveSession} LiveSession */

/** @param {LiveSession} session */
const summaryOf = (session) => session.summary();

test('images become content blocks and the log keeps only their metadata', async () => {
  const png = attachment('image/png');
  const jpeg = attachment('image/jpeg', 40);
  const block = (/** @type {import('../../src/protocol.js').ImageAttachment} */ image) => ({
    type: 'image',
    source: { type: 'base64', media_type: image.mediaType, data: image.data },
  });
  const cases = {
    'text and images': {
      text: 'look',
      images: [png, jpeg],
      content: [block(png), block(jpeg), { type: 'text', text: 'look' }],
      meta: [
        { mediaType: 'image/png', bytes: imageBytes('image/png').length },
        { mediaType: 'image/jpeg', bytes: imageBytes('image/jpeg', 40).length },
      ],
      title: 'look',
    },
    'images only': {
      text: '',
      images: [png],
      content: [block(png)],
      meta: [{ mediaType: 'image/png', bytes: imageBytes().length }],
      title: 'New session',
    },
    'text only': { text: 'plain', images: [], content: 'plain', meta: undefined, title: 'plain' },
  };
  for (const [name, { text, images, content, meta, title }] of Object.entries(cases)) {
    const { session, query } = await startSession();
    session.send(text, images);
    assert.deepEqual((await query.nextUserMessage()).message, { role: 'user', content }, name);
    const event = findEvent(session, 'user');
    assert.deepEqual(event.images, meta, name);
    assert.equal(event.text, text, name);
    assert.equal(summaryOf(session).title, title, name);
    assert.equal(JSON.stringify(eventsOf(session)).includes(png.data), false, name);
  }
});

test('files become text blocks after the typed text and the log keeps only their metadata', async () => {
  const config = { name: 'config.json', text: '{"token": "hidden"}' };
  const fileBlock = {
    type: 'text',
    text: '<attached-file name="config.json">\n{"token": "hidden"}\n</attached-file>',
  };
  const cases = {
    'text and a file': {
      text: 'read it',
      attachments: [config],
      content: [{ type: 'text', text: 'read it' }, fileBlock],
      title: 'read it',
    },
    'a file only': {
      text: '',
      attachments: [config],
      content: [fileBlock],
      title: 'New session',
    },
  };
  for (const [name, { text, attachments, content, title }] of Object.entries(cases)) {
    const { session, query } = await startSession();
    session.send(text, attachments);
    assert.deepEqual((await query.nextUserMessage()).message, { role: 'user', content }, name);
    const event = findEvent(session, 'user');
    assert.deepEqual(event.files, [{ name: 'config.json', bytes: 19 }], name);
    assert.equal(event.images, undefined, name);
    assert.equal(summaryOf(session).title, title, name);
    assert.equal(JSON.stringify(eventsOf(session)).includes('hidden'), false, name);
  }
});

test('a first prompt can carry images and files', async () => {
  const { manager, queries } = setupManager();
  const session = await manager.create({
    prompt: '',
    images: [attachment()],
    files: [{ name: 'a.yaml', text: 'a: 1' }],
  });
  const { message } = await queries[0].nextUserMessage();
  assert.deepEqual(
    message.content.map((/** @type {{type: string}} */ block) => block.type),
    ['image', 'text'],
  );
  assert.equal(findEvent(session, 'user').images.length, 1);
  assert.deepEqual(findEvent(session, 'user').files, [{ name: 'a.yaml', bytes: 4 }]);
});
