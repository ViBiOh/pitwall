import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createSessionActions } from '../../src/web/js/lib/session-actions.js';
import { ApiError } from '../../src/web/js/net/api.js';
import { run, sessionState } from './dom/state.js';
import { summary } from './helpers/wire-events.js';

/** @typedef {import('../../src/web/js/lib/state.js').AppState} AppState */

const PAST_ID = '11111111-2222-3333-4444-555555555555';

/** @type {AppState} */
let state;
/** @type {string[]} */
let log;
/** @type {Record<string, unknown>[]} */
let created;
/** @type {Error|null} */
let createFails;
/** @type {Error|null} */
let sendFails;
/** @type {ReturnType<typeof createSessionActions>} */
let actions;

beforeEach(() => {
  state = sessionState();
  log = [];
  created = [];
  createFails = null;
  sendFails = null;
  actions = createSessionActions({
    api: {
      send: async (sessionId, text, images = [], shell = false) => {
        log.push(`send ${sessionId} ${text} ${images.length}${shell ? ' shell' : ''}`);
        if (sendFails) {
          throw sendFails;
        }
        return { uuid: 'message' };
      },
      createSession: async (request) => {
        created.push({ ...request });
        if (createFails) {
          throw createFails;
        }
        return { session: summary({ id: 'new', harness: request.harness ?? 'claude' }) };
      },
    },
    getState: () => state,
    adopt: (session) => log.push(`adopt ${session.id}`),
    navigate: (hash) => log.push(`navigate ${hash}`),
    rememberHarness: (harness) => log.push(`remember ${harness}`),
    fail: (err) => log.push(`fail ${/** @type {Error} */ (err).message}`),
  });
});

describe('session actions send', () => {
  it('sends to the live session on screen', async () => {
    assert.equal(await actions.send('hi', []), true);
    assert.deepEqual(log, ['send s1 hi 0']);
  });

  it('sends to the target it was given, whatever the screen shows now', async () => {
    state = run([{ type: 'route/changed', value: { view: 'home' } }], sessionState());
    assert.equal(await actions.send('late', [], { target: 's1' }), true);
    assert.deepEqual(log, ['send s1 late 0']);
    assert.deepEqual(created, []);

    await actions.send('back', [], { target: PAST_ID });
    assert.deepEqual(
      created.map(({ resume }) => resume),
      [PAST_ID],
    );
  });

  it('sends a command with the shell flag to a live and a past session', async () => {
    assert.equal(await actions.send('ls', [], { shell: true }), true);
    assert.deepEqual(log, ['send s1 ls 0 shell']);

    state = run([{ type: 'route/changed', value: { view: 'session', id: PAST_ID } }], state);
    await actions.send('git log', [], { shell: true });
    assert.deepEqual(
      created.map(({ resume, prompt, shell, images }) => ({ resume, prompt, shell, images })),
      [{ resume: PAST_ID, prompt: 'git log', shell: true, images: undefined }],
    );
  });

  it('attaches images only when there are some', async () => {
    const image = { mediaType: 'image/png', data: 'AA==' };
    await actions.send('hi', [/** @type {any} */ (image)]);
    assert.deepEqual(log, ['send s1 hi 1']);
    state = run([{ type: 'route/changed', value: { view: 'session', id: PAST_ID } }], state);
    await actions.send('hi', [/** @type {any} */ (image)]);
    assert.deepEqual(created[0].images, [image]);
    assert.equal('files' in created[0], false);
  });

  it('attaches files to a resumed session apart from images', async () => {
    const config = { name: 'a.yaml', text: 'a: 1' };
    state = run([{ type: 'route/changed', value: { view: 'session', id: PAST_ID } }], state);
    await actions.send('', [config]);
    assert.deepEqual(created[0].files, [config]);
    assert.equal('images' in created[0], false);
  });

  describe('a past session on screen', () => {
    beforeEach(() => {
      state = run(
        [{ type: 'route/changed', value: { view: 'session', id: PAST_ID } }],
        sessionState(),
      );
    });

    it('resumes it with the message', async () => {
      assert.equal(await actions.send('hi', []), true);
      assert.equal(created[0].resume, PAST_ID);
      assert.equal(created[0].prompt, 'hi');
      assert.deepEqual(log, ['adopt new']);
    });

    it('sends to it when another tab resumed it first', async () => {
      createFails = new ApiError(409, 'already_live', 'live');
      assert.equal(await actions.send('hi', []), true);
      assert.deepEqual(log, [`send ${PAST_ID} hi 0`, `navigate #/s/${PAST_ID}`]);
    });

    it('reports any other refusal', async () => {
      createFails = new ApiError(429, 'too_many', 'busy');
      assert.equal(await actions.send('hi', []), false);
      assert.deepEqual(log, ['fail busy']);
    });
  });

  it('reports a failed send', async () => {
    sendFails = new ApiError(500, 'internal', 'broke');
    assert.equal(await actions.send('hi', []), false);
    assert.deepEqual(log, ['send s1 hi 0', 'fail broke']);
  });

  it('does nothing on the home view', async () => {
    state = run([{ type: 'route/changed', value: { view: 'home' } }], sessionState());
    assert.equal(await actions.send('hi', []), false);
    assert.deepEqual(log, []);
  });
});

describe('session actions start', () => {
  it('starts a session with nothing sent, in the chosen mode and the given directory', async () => {
    state = run([{ type: 'mode/changed', value: 'plan' }], sessionState());
    await actions.start('/work/app');
    assert.deepEqual(created, [{ permissionMode: 'plan', harness: 'claude', cwd: '/work/app' }]);
    assert.deepEqual(log, ['adopt new']);
  });

  it('leaves the mode and the harness out before the server info arrives', async () => {
    state = { ...sessionState(), draftMode: null, draftHarness: null };
    await actions.start('/work');
    assert.deepEqual(created, [{ cwd: '/work' }]);
  });

  it('starts it on the draft harness', async () => {
    state = run([{ type: 'harness/changed', value: 'pi' }], sessionState());
    await actions.start('/work/app');
    assert.equal(created[0].harness, 'pi');
  });

  it('throws what the server refused with, and adopts nothing', async () => {
    createFails = new ApiError(429, 'too_many_sessions', 'full');
    await assert.rejects(actions.start('/work'), createFails);
    assert.deepEqual(log, []);
  });
});

describe('session actions switchHarness', () => {
  const unstarted = () =>
    run(
      [
        {
          type: 'stream/sessions',
          sessions: [summary({ id: 'n1', cwd: '/work/app', started: false })],
        },
      ],
      sessionState(),
    );

  it('starts a session in the same directory on the harness and remembers it', async () => {
    state = unstarted();
    assert.equal(await actions.switchHarness('n1', 'pi'), 'pi');
    assert.deepEqual(
      created.map(({ harness, cwd, resume }) => ({ harness, cwd, resume })),
      [{ harness: 'pi', cwd: '/work/app', resume: undefined }],
    );
    assert.deepEqual(log, ['adopt new', 'remember pi']);
  });

  it('keeps the harness and remembers nothing when the server refuses', async () => {
    state = unstarted();
    createFails = new ApiError(429, 'too_many_sessions', 'full');
    assert.equal(await actions.switchHarness('n1', 'pi'), null);
    assert.deepEqual(log, ['fail full']);
  });

  it('leaves a session something was sent to on its harness', async () => {
    assert.equal(await actions.switchHarness('s1', 'pi'), 'claude');
    assert.deepEqual(created, []);
    assert.deepEqual(log, []);
  });

  it('does nothing for a session it does not know', async () => {
    assert.equal(await actions.switchHarness('gone', 'pi'), null);
    assert.deepEqual(created, []);
  });
});

describe('session actions resume', () => {
  it('resumes with the draft mode and adopts the session', async () => {
    state = run([{ type: 'mode/changed', value: 'acceptEdits' }], sessionState());
    const session = await actions.resume(PAST_ID);
    assert.equal(session?.id, 'new');
    assert.deepEqual(created, [{ resume: PAST_ID, permissionMode: 'acceptEdits' }]);
    assert.equal('harness' in created[0], false);
    assert.deepEqual(log, ['adopt new']);
  });

  it('returns null and reports a refusal', async () => {
    createFails = new ApiError(404, 'not_found', 'gone');
    assert.equal(await actions.resume(PAST_ID), null);
    assert.deepEqual(log, ['fail gone']);
  });
});
