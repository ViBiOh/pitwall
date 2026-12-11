import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createSessionActions } from '../../src/web/js/lib/session-actions.js';
import { ApiError } from '../../src/web/js/net/api.js';
import { draftState, run, sessionState } from './dom/state.js';
import { summary } from './helpers/events.js';

/** @typedef {import('../../src/web/js/lib/store.js').AppState} AppState */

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
        return { session: summary({ id: 'new' }) };
      },
    },
    getState: () => state,
    adopt: (session) => log.push(`adopt ${session.id}`),
    navigate: (hash) => log.push(`navigate ${hash}`),
    fail: (err) => log.push(`fail ${/** @type {Error} */ (err).message}`),
  });
});

describe('session actions send', () => {
  it('sends to the live session on screen', async () => {
    assert.equal(await actions.send('hi', []), true);
    assert.deepEqual(log, ['send s1 hi 0']);
  });

  it('sends to the target it was given, whatever the screen shows now', async () => {
    state = draftState();
    assert.equal(await actions.send('late', [], { target: 's1' }), true);
    assert.deepEqual(log, ['send s1 late 0']);
    assert.deepEqual(created, []);

    state = sessionState();
    assert.equal(await actions.send('fresh', [], { target: 'new' }), true);
    assert.deepEqual(
      created.map(({ resume, prompt }) => ({ resume, prompt })),
      [{ resume: undefined, prompt: 'fresh' }],
    );

    await actions.send('back', [], { target: PAST_ID });
    assert.deepEqual(
      created.map(({ resume }) => resume),
      [undefined, PAST_ID],
    );
  });

  it('sends a command with the shell flag to a live, a new and a past session', async () => {
    assert.equal(await actions.send('ls', [], { shell: true }), true);
    assert.deepEqual(log, ['send s1 ls 0 shell']);

    state = draftState();
    await actions.send('pwd', [], { shell: true });
    state = run([{ type: 'route/changed', route: { view: 'session', id: PAST_ID } }], state);
    await actions.send('git log', [], { shell: true });
    assert.deepEqual(
      created.map(({ resume, prompt, shell, images }) => ({ resume, prompt, shell, images })),
      [
        { resume: undefined, prompt: 'pwd', shell: true, images: undefined },
        { resume: PAST_ID, prompt: 'git log', shell: true, images: undefined },
      ],
    );
  });

  it('starts a session from the draft, with the chosen mode and directory', async () => {
    state = run(
      [
        { type: 'draftMode/changed', mode: 'plan' },
        { type: 'draftCwd/changed', cwd: '/work/app' },
      ],
      draftState(),
    );
    assert.equal(await actions.send('hi', []), true);
    assert.deepEqual(created, [{ permissionMode: 'plan', cwd: '/work/app', prompt: 'hi' }]);
    assert.deepEqual(log, ['adopt new']);
  });

  it('starts on the model and effort picked for the draft, and leaves out what was not', async () => {
    /** @type {Record<string, {actions: import('../../src/web/js/lib/store.js').Action[], want: Record<string, string>}>} */
    const cases = {
      'both picked': {
        actions: [
          { type: 'draftModel/changed', model: 'sonnet' },
          { type: 'draftEffort/changed', effort: 'high' },
        ],
        want: { model: 'sonnet', effort: 'high' },
      },
      'nothing picked': { actions: [], want: {} },
    };
    for (const [name, { actions: picks, want }] of Object.entries(cases)) {
      created = [];
      state = run(picks, draftState());
      await actions.send('hi', []);
      const { model, effort } = created[0];
      assert.deepEqual(
        { ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) },
        want,
        name,
      );
    }
  });

  it('leaves the mode out before the server info arrives', async () => {
    state = { ...draftState(), draftMode: null };
    await actions.send('hi', []);
    assert.equal('permissionMode' in created[0], false);
  });

  it('attaches images only when there are some', async () => {
    const image = { mediaType: 'image/png', data: 'AA==' };
    await actions.send('hi', [/** @type {any} */ (image)]);
    assert.deepEqual(log, ['send s1 hi 1']);
    state = draftState();
    await actions.send('hi', [/** @type {any} */ (image)]);
    assert.deepEqual(created[0].images, [image]);
    assert.equal('files' in created[0], false);
  });

  it('attaches files to a new session apart from images', async () => {
    const config = { name: 'a.yaml', text: 'a: 1' };
    state = draftState();
    await actions.send('', [config]);
    assert.deepEqual(created[0].files, [config]);
    assert.equal('images' in created[0], false);
  });

  describe('a past session on screen', () => {
    beforeEach(() => {
      state = run(
        [{ type: 'route/changed', route: { view: 'session', id: PAST_ID } }],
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
    state = run([{ type: 'route/changed', route: { view: 'home' } }], sessionState());
    assert.equal(await actions.send('hi', []), false);
    assert.deepEqual(log, []);
  });
});

describe('session actions resume', () => {
  it('resumes with the draft mode and adopts the session', async () => {
    state = run([{ type: 'draftMode/changed', mode: 'acceptEdits' }], sessionState());
    const session = await actions.resume(PAST_ID);
    assert.equal(session?.id, 'new');
    assert.deepEqual(created, [{ resume: PAST_ID, permissionMode: 'acceptEdits' }]);
    assert.deepEqual(log, ['adopt new']);
  });

  it('returns null and reports a refusal', async () => {
    createFails = new ApiError(404, 'not_found', 'gone');
    assert.equal(await actions.resume(PAST_ID), null);
    assert.deepEqual(log, ['fail gone']);
  });
});
