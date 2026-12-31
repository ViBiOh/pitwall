import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { event, summary } from '../helpers/wire-events.js';
import { waitFor } from '../../helpers/wait.js';
import { LIMITS } from '../helpers/limits.js';
import { all, fakeEvent, focused, installDom, one, trackObjectUrls } from './dom.js';
import { INFO, run, sessionState, unstartedState, withPi } from './state.js';

/** @typedef {import('../../../src/web/js/lib/state.js').AppState} AppState */

installDom();
const { createComposer } = await import('../../../src/web/js/ui/composer.js');

const MAX_IMAGES = LIMITS.maxImages;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1];
const TEXT = [...'not an image'].map((char) => char.charCodeAt(0));

/**
 * @param {string} name
 * @param {string} type
 * @param {number[]} bytes
 */
const file = (name, type, bytes) => new File([Uint8Array.from(bytes)], name, { type });
const png = (/** @type {string} */ name = 'shot.png') => file(name, 'image/png', PNG);

/** @type {ReturnType<typeof installDom>} */
let dom;
/** @type {ReturnType<typeof trackObjectUrls>} */
let urls;
/** @type {{text: string, attachments: import('../../../src/protocol.js').Attachment[], shell?: boolean, now?: boolean, target?: string}[]} */
let sent;
/** @type {string[]} */
let notices;
/** @type {[string, string][]} */
let drafts;
/** @type {boolean} */
let accept;
/** @type {ReturnType<typeof createComposer>} */
let composer;
/** @type {ReturnType<typeof mock.method>} */
let sliceSpy;
/** @type {string[]} */
let skillLoads;
/** @type {import('../../../src/web/js/lib/attempt.js').Answer<import('../../../src/protocol.js').Skill[]>} */
let skillsAnswer;

/** @param {AppState} state */
function show(state) {
  composer.update(state);
}

const textarea = () => one(composer.el, 'textarea');
const sendButton = () => one(composer.el, '[aria-label="Send"]');
const thumbs = () => all(composer.el, '.thumb');

/** @param {string} text */
function type(text) {
  textarea().value = text;
  textarea().dispatchEvent(fakeEvent('input'));
}

/**
 * @param {File[]} files
 * @param {{text?: string, target?: unknown}} [options]
 */
function paste(files, { text = '', target = textarea() } = {}) {
  const event = fakeEvent('paste', {
    target,
    clipboardData: {
      items: files.map((item) => ({ kind: 'file', getAsFile: () => item })),
      files,
      getData: () => text,
    },
  });
  dom.document.dispatchEvent(event);
  return event;
}

/** @param {File[]} files */
function drop(files) {
  const event = fakeEvent('drop', { dataTransfer: { types: ['Files'], files } });
  dom.document.dispatchEvent(event);
  return event;
}

/** @param {number} count */
const attached = (count) => waitFor(() => thumbs().length === count, `${count} thumbnails`);

beforeEach(() => {
  sliceSpy = mock.method(File.prototype, 'slice');
  dom = installDom();
  urls = trackObjectUrls();
  sent = [];
  notices = [];
  drafts = [];
  accept = true;
  skillLoads = [];
  skillsAnswer = { ok: true, value: [] };
  composer = createComposer({
    onDraft: (key, text) => drafts.push([key, text]),
    onSend: async (text, attachments, { shell, now, target }) => {
      sent.push({ text, attachments, shell, now, target });
      return accept;
    },
    onInterrupt: () => {},
    onNotice: (message) => notices.push(message),
    loadSkills: async (sessionId) => {
      skillLoads.push(sessionId);
      return skillsAnswer;
    },
  });
  show(sessionState());
});

afterEach(() => mock.restoreAll());

describe('composer send', () => {
  it('sends the trimmed text and clears the box and the saved draft', async () => {
    type('  hello  ');
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    assert.equal(sent[0].text, 'hello');
    await waitFor(() => textarea().value === '', 'a cleared box');
    assert.deepEqual(drafts.at(-1), ['s1', '']);
  });

  it('sends now only when asked to', async () => {
    type('wait your turn');
    await composer.submit();
    type('drop everything');
    await composer.submit({ now: true });
    assert.deepEqual(
      sent.map(({ text, now }) => [text, now]),
      [
        ['wait your turn', false],
        ['drop everything', true],
      ],
    );
  });

  it('keeps the text when the send is refused', async () => {
    accept = false;
    type('hello');
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    await waitFor(() => sendButton().disabled === false, 'the button back');
    assert.equal(textarea().value, 'hello');
  });

  it('does not clear text typed while the send was in flight', async () => {
    type('first');
    sendButton().click();
    type('first and more');
    await waitFor(() => sent.length === 1, 'a send');
    await waitFor(() => sendButton().disabled === false, 'the button back');
    assert.equal(textarea().value, 'first and more');
  });

  it('sends to the session the message was written in when the screen changes meanwhile', async () => {
    paste([png()]);
    await attached(1);
    type('for s1');
    sendButton().click();
    show(unstartedState());
    await waitFor(() => sent.length === 1, 'a send');
    assert.equal(sent[0].target, 's1');
    assert.equal(sent[0].text, 'for s1');
    await waitFor(
      () => drafts.some(([key, text]) => key === 's1' && text === ''),
      'a cleared draft',
    );
  });

  it('keeps a draft edited after the send when the screen changes meanwhile', async () => {
    paste([png()]);
    await attached(1);
    type('for s1');
    sendButton().click();
    type('for s1, and a second thought');
    show(unstartedState());
    await waitFor(() => sent.length === 1, 'a send');
    await waitFor(() => !composer.el.hasAttribute('aria-busy'), 'the send over');
    assert.equal(sent[0].text, 'for s1');
    assert.equal(
      drafts.some(([key, text]) => key === 's1' && text === ''),
      false,
    );
  });

  it('targets a session nothing was sent to by its id', async () => {
    show(unstartedState());
    type('fresh');
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    assert.equal(sent[0].target, 'n1');
  });

  it('disables send for an empty box and enables it for an image alone', async () => {
    assert.equal(sendButton().disabled, true);
    paste([png()]);
    await attached(1);
    assert.equal(sendButton().disabled, false);
  });

  it('sends an image with no text as base64 and the type its bytes say', async () => {
    paste([file('photo.png', 'image/png', JPEG)]);
    await attached(1);
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    assert.equal(sent[0].text, '');
    assert.deepEqual(sent[0].attachments, [
      { mediaType: 'image/jpeg', data: Buffer.from(JPEG).toString('base64') },
    ]);
  });

  it('sends a text file as its name and text, next to an image', async () => {
    const json = file(
      'a"b<c>.json',
      'application/json',
      [...'{"a": 1}'].map((char) => char.charCodeAt(0)),
    );
    paste([png(), json]);
    await attached(2);
    type('look');
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    assert.deepEqual(sent[0].attachments, [
      { mediaType: 'image/png', data: Buffer.from(PNG).toString('base64') },
      { name: 'a_b_c_.json', text: '{"a": 1}' },
    ]);
  });

  it('removes the thumbnails and revokes their URLs once the send is accepted', async () => {
    paste([png('a.png'), png('b.png')]);
    await attached(2);
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    await attached(0);
    assert.equal(urls.live.size, 0);
  });

  it('keeps the thumbnails when the send is refused', async () => {
    accept = false;
    paste([png()]);
    await attached(1);
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    await waitFor(() => sendButton().disabled === false, 'the button back');
    assert.equal(thumbs().length, 1);
    assert.equal(urls.live.size, 1);
  });
});

describe('the agent of the session', () => {
  it('names the agent of the open session in the box and on the stop button', () => {
    const stop = () => one(composer.el, '[aria-label="Stop"]');
    assert.equal(textarea().placeholder, 'Message Claude Code…');
    assert.match(stop().title, /^Stop Claude Code \(/);
    show(
      run(
        [{ type: 'stream/sessions', sessions: [summary({ harness: 'pi' })] }],
        withPi(sessionState()),
      ),
    );
    assert.equal(textarea().placeholder, 'Message pi…');
    assert.match(stop().title, /^Stop pi \(/);
  });
});

describe('growing with the text', () => {
  it('holds the box height while the text area is measured, so the transcript never moves', () => {
    const box = one(composer.el, '.composer-box');
    /** @type {string[]} */
    const steps = [];
    for (const [name, element] of /** @type {const} */ ([
      ['box', box],
      ['text', textarea()],
    ])) {
      const { setProperty } = element.style;
      element.style.setProperty = (/** @type {string} */ prop, /** @type {string} */ value) => {
        steps.push(`${name} ${prop} ${value}`);
        setProperty(prop, value);
      };
    }
    type('hello');
    assert.deepEqual(steps, [
      'box min-height 100px',
      'text height auto',
      'text height 100px',
      'box min-height ',
    ]);
  });
});

describe('shell commands', () => {
  const badge = () => one(composer.el, '.shell-badge');
  const box = () => one(composer.el, '.composer-box');

  it('marks a draft that starts with ! as a shell command, and only then', () => {
    const cases = {
      'a command': { text: '!ls', shell: true },
      'a lone mark': { text: '!', shell: true },
      'a message': { text: 'ls', shell: false },
      'a mark later on': { text: 'run !ls', shell: false },
      'a space before the mark': { text: ' !ls', shell: false },
      'an empty box': { text: '', shell: false },
    };
    for (const [name, { text, shell }] of Object.entries(cases)) {
      type(text);
      assert.equal(badge().hidden, !shell, name);
      assert.equal(box().hasAttribute('data-shell'), shell, name);
    }
  });

  it('sends the command without the mark, with the shell flag', async () => {
    type('!  git status  ');
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    assert.deepEqual(sent[0], {
      text: 'git status',
      attachments: [],
      shell: true,
      now: false,
      target: 's1',
    });
    await waitFor(() => textarea().value === '', 'a cleared box');
    assert.equal(badge().hidden, true);
  });

  it('sends a message as a message', async () => {
    type('hello');
    sendButton().click();
    await waitFor(() => sent.length === 1, 'a send');
    assert.deepEqual(sent[0], {
      text: 'hello',
      attachments: [],
      shell: false,
      now: false,
      target: 's1',
    });
  });

  it('writes a command handed to it, marked and left for the user to send', () => {
    type('half a message');
    const text = '!git status\ngit log';
    composer.writeShellCommand('git status\ngit log');
    assert.equal(textarea().value, text);
    assert.equal(textarea().selectionStart, text.length);
    assert.equal(badge().hidden, false);
    assert.equal(sendButton().disabled, false);
    assert.deepEqual(drafts.at(-1), ['s1', text]);
    assert.equal(focused(), textarea());
    assert.deepEqual(sent, []);
  });

  it('writes no command in a session that failed, and says why', () => {
    show(
      run([{ type: 'stream/sessions', sessions: [summary({ status: 'failed' })] }], sessionState()),
    );
    composer.writeShellCommand('ls');
    assert.equal(textarea().value, '');
    assert.deepEqual(notices, ['This session failed. Resume it to continue.']);
  });

  it('cannot send a mark alone', () => {
    type('!   ');
    assert.equal(sendButton().disabled, true);
  });

  it('refuses a command with attachments and keeps both', async () => {
    paste([file('ci.yml', '', TEXT)]);
    await attached(1);
    type('!ls');
    await composer.submit();
    assert.deepEqual(sent, []);
    assert.equal(notices.length, 1);
    assert.equal(textarea().value, '!ls');
    assert.equal(thumbs().length, 1);
  });

  it('shows the mark of a saved draft when switching to it', () => {
    show(sessionState([{ type: 'draft/changed', key: 'n1', text: '!make' }]));
    show(unstartedState([{ type: 'draft/changed', key: 'n1', text: '!make' }]));
    assert.equal(badge().hidden, false);
  });
});

describe('pasting and dropping images', () => {
  it('attaches a pasted screenshot and swallows the paste', async () => {
    const event = paste([png()]);
    await attached(1);
    assert.equal(event.defaultPrevented, true);
  });

  it('lets text through when the clipboard also carries text', async () => {
    const event = paste([png()], { text: 'copied text' });
    await attached(1);
    assert.equal(event.defaultPrevented, false);
  });

  it('ignores a paste into another field', async () => {
    const other = dom.document.createElement('input');
    paste([png()], { target: other });
    assert.equal(sliceSpy.mock.callCount(), 0);
    assert.equal(thumbs().length, 0);
  });

  it('attaches a pasted text file of an accepted extension as a file tile', async () => {
    paste([file('ci.YAML', '', TEXT)]);
    await attached(1);
    assert.equal(one(thumbs()[0], '.thumb-name').textContent, 'ci.YAML');
    assert.equal(one(thumbs()[0], '.thumb-file').getAttribute('aria-label'), 'File 1: ci.YAML');
    assert.equal(one(thumbs()[0], '.thumb-remove').getAttribute('aria-label'), 'Remove file 1');
    assert.equal(all(composer.el, '.thumb-image').length, 0);
  });

  it('ignores a paste of files that are neither images nor accepted text files', async () => {
    const event = paste([file('notes.pdf', 'application/pdf', TEXT)]);
    assert.equal(sliceSpy.mock.callCount(), 0);
    assert.equal(thumbs().length, 0);
    assert.equal(event.defaultPrevented, false);
  });

  it('attaches dropped files and keeps the browser from opening them', async () => {
    const event = drop([png('a.png'), png('b.png')]);
    await attached(2);
    assert.equal(event.defaultPrevented, true);
  });

  it('still keeps the browser from opening a drop it cannot attach', async () => {
    show(sessionState([{ type: 'ui/open', name: 'help', open: true }]));
    const event = drop([png()]);
    assert.equal(sliceSpy.mock.callCount(), 0);
    assert.equal(event.defaultPrevented, true);
    assert.equal(thumbs().length, 0);
  });

  it('picks files with the paperclip input', async () => {
    const picker = one(composer.el, 'input');
    picker.files = [png()];
    picker.dispatchEvent(fakeEvent('change'));
    await attached(1);
  });

  it('says why a file is refused', async () => {
    paste([file('notes.pdf', 'image/png', TEXT)]);
    await waitFor(() => notices.length === 1, 'a notice');
    assert.equal(
      notices[0],
      'notes.pdf is not a PNG, JPEG, GIF or WebP image, nor a .json, .yaml, .yml, .toml, .csv, .md or .txt file',
    );
    assert.equal(thumbs().length, 0);
    assert.equal(urls.created.length, 0);
  });

  it('types a dropped file by its bytes when the browser gave it no type', async () => {
    drop([file('shot', '', PNG)]);
    await attached(1);
  });

  it('accepts no more than the limit and says so once', async () => {
    paste(Array.from({ length: MAX_IMAGES + 2 }, (_slot, index) => png(`${index}.png`)));
    await attached(MAX_IMAGES);
    assert.deepEqual(notices, [`At most ${MAX_IMAGES} images per message`]);
  });
});

describe('limits announced by the server', () => {
  /** @param {Partial<typeof LIMITS>} limits */
  const withLimits = (limits) =>
    run(
      [{ type: 'info/refreshed', info: { ...INFO, limits: { ...LIMITS, ...limits } } }],
      sessionState(),
    );

  it('caps the files at the announced count', async () => {
    show(withLimits({ maxFiles: 1 }));
    drop([file('a.json', '', TEXT), file('b.json', '', TEXT)]);
    await attached(1);
    assert.deepEqual(notices, ['At most 1 file per message']);
  });

  it('caps the images at the announced count', async () => {
    show(withLimits({ maxImages: 1 }));
    paste([png('a.png'), png('b.png')]);
    await attached(1);
    assert.deepEqual(notices, ['At most 1 image per message']);
  });

  it('refuses a type the server does not take', async () => {
    show(withLimits({ imageMediaTypes: ['image/jpeg'] }));
    paste([png('a.png')]);
    await waitFor(() => notices.length === 1, 'a notice');
    assert.equal(
      notices[0],
      'a.png is not a JPEG image, nor a .json, .yaml, .yml, .toml, .csv, .md or .txt file',
    );
  });

  it('lets the file picker offer exactly the announced types', () => {
    show(withLimits({ imageMediaTypes: ['image/png', 'image/webp'], fileExtensions: ['.json'] }));
    assert.equal(one(composer.el, 'input').getAttribute('accept'), 'image/png,image/webp,.json');
  });
});

describe('object URLs', () => {
  it('revokes the URL of a removed thumbnail only', async () => {
    paste([png('a.png'), png('b.png')]);
    await attached(2);
    one(thumbs()[0], '.thumb-remove').click();
    assert.equal(thumbs().length, 1);
    assert.deepEqual(urls.revoked, ['blob:test/1']);
    assert.deepEqual([...urls.live], ['blob:test/2']);
  });

  it('holds no URL for a draft that is not on screen and brings its images back', async () => {
    paste([png()]);
    await attached(1);
    show(unstartedState());
    assert.equal(urls.live.size, 0);
    assert.equal(thumbs().length, 0);
    show(sessionState());
    assert.equal(thumbs().length, 1);
    assert.equal(urls.live.size, 1);
  });

  it('keeps the images of each draft apart', async () => {
    paste([png()]);
    await attached(1);
    show(unstartedState());
    paste([png('x.png'), png('y.png')]);
    await attached(2);
    show(sessionState());
    assert.equal(thumbs().length, 1);
  });

  it('drops the images of a session that has ended', async () => {
    paste([png()]);
    await attached(1);
    show(run([{ type: 'stream/sessions', sessions: [] }], sessionState()));
    assert.equal(thumbs().length, 0);
    assert.equal(urls.live.size, 0);
  });

  it('drops the images of a session that was closed while another is open', async () => {
    paste([png()]);
    await attached(1);
    show(
      unstartedState([
        { type: 'stream/sessions', sessions: [summary({ id: 'n1', started: false })] },
      ]),
    );
    show(sessionState());
    assert.equal(urls.live.size, 0);
    assert.equal(thumbs().length, 0);
  });

  it('keeps the images when the session list changes but the session stays', async () => {
    paste([png()]);
    await attached(1);
    show(run([{ type: 'info/refreshed', info: INFO }], sessionState()));
    assert.equal(thumbs().length, 1);
  });
});

describe('slash commands', () => {
  /** @param {string} name @param {string} [description] @param {string} [argumentHint] */
  const skill = (name, description = '', argumentHint = '') => ({
    name,
    description,
    argumentHint,
  });
  const SKILLS = [
    skill('code-review', 'Review the diff', '[target]'),
    skill('deploy', 'Ship to production'),
    skill('review', 'Review a pull request'),
  ];
  const menu = () => one(composer.el, '.command-menu');
  const options = () => all(composer.el, '.command-option');
  const names = () => options().map((option) => one(option, '.command-name').textContent);
  const status = () => one(composer.el, '.command-status');
  const withSkills = (skills = SKILLS) =>
    run([{ type: 'skills/loaded', sessionId: 's1', skills }], sessionState());

  /** @param {string} key @param {Record<string, unknown>} [extra] */
  function press(key, extra = {}) {
    let stopped = false;
    const event = fakeEvent('keydown', {
      key,
      stopPropagation: () => {
        stopped = true;
      },
      ...extra,
    });
    textarea().dispatchEvent(event);
    return { prevented: event.defaultPrevented, stopped };
  }

  it('asks for the skills of the session once, and lists them when they arrive', async () => {
    type('/');
    assert.equal(menu().hidden, false);
    assert.equal(status().textContent, 'Loading skills…');
    show(withSkills());
    assert.deepEqual(names(), ['/code-review [target]', '/deploy', '/review']);
    type('/r');
    type('/');
    await waitFor(() => skillLoads.length > 0, 'a load');
    assert.deepEqual(skillLoads, ['s1']);
  });

  it('asks again once the store drops the skills, as after a server restart', async () => {
    type('/');
    await waitFor(() => skillLoads.length === 1, 'a load');
    show(withSkills());
    assert.deepEqual(names(), ['/code-review [target]', '/deploy', '/review']);
    type('');
    show(sessionState());
    type('/');
    assert.equal(status().textContent, 'Loading skills…');
    await waitFor(() => skillLoads.length === 2, 'a second load');
    assert.deepEqual(skillLoads, ['s1', 's1']);
  });

  it('narrows the list as the name is typed, and marks what matched', () => {
    show(withSkills());
    type('/rev');
    assert.deepEqual(names(), ['/review', '/code-review [target]']);
    assert.equal(one(options()[0], '.command-found').textContent, 'rev');
    assert.equal(textarea().getAttribute('aria-activedescendant'), options()[0].getAttribute('id'));
    assert.equal(options()[0].getAttribute('aria-selected'), 'true');
    type('/prod');
    assert.deepEqual(names(), ['/deploy']);
    assert.equal(one(options()[0], '.command-found').textContent, 'prod');
  });

  it('closes once a space ends the name, or when the caret leaves it', () => {
    show(withSkills());
    type('/review ');
    assert.equal(menu().hidden, true);
    type('/rev');
    textarea().setSelectionRange(0, 0);
    textarea().dispatchEvent(fakeEvent('keyup', { key: 'Home' }));
    assert.equal(menu().hidden, true);
    assert.equal(textarea().hasAttribute('aria-activedescendant'), false);
  });

  /** @type {Record<string, {keys: string[], want: string}>} */
  const picks = {
    'Enter on the first row': { keys: ['Enter'], want: '/code-review ' },
    'Tab after moving down': { keys: ['ArrowDown', 'Tab'], want: '/deploy ' },
    'Enter after moving up past the top': { keys: ['ArrowUp', 'Enter'], want: '/review ' },
  };
  for (const [name, { keys, want }] of Object.entries(picks)) {
    it(`fills in the command with ${name}, without sending`, () => {
      show(withSkills());
      type('/');
      const outcomes = keys.map((key) => press(key));
      assert.deepEqual(outcomes.at(-1), { prevented: true, stopped: true });
      assert.equal(textarea().value, want);
      assert.equal(textarea().selectionStart, want.length);
      assert.equal(menu().hidden, true);
      assert.deepEqual(drafts.at(-1), ['s1', want]);
      assert.deepEqual(sent, []);
    });
  }

  it('keeps the arguments already typed after the name', () => {
    show(withSkills());
    type('/dep main');
    textarea().setSelectionRange(4, 4);
    textarea().dispatchEvent(fakeEvent('click'));
    press('Enter');
    assert.equal(textarea().value, '/deploy main');
  });

  it('fills in the command a click picks, keeping the focus in the box', () => {
    show(withSkills());
    type('/');
    const down = fakeEvent('pointerdown');
    options()[2].dispatchEvent(down);
    assert.equal(down.defaultPrevented, true);
    options()[2].click();
    assert.equal(textarea().value, '/review ');
  });

  it('closes on Escape without stopping the turn, until the text changes', () => {
    show(withSkills());
    type('/re');
    assert.deepEqual(press('Escape'), { prevented: true, stopped: true });
    assert.equal(menu().hidden, true);
    textarea().dispatchEvent(fakeEvent('click'));
    assert.equal(menu().hidden, true);
    type('/rev');
    assert.equal(menu().hidden, false);
  });

  it('lets Enter send when nothing matches, and says so', () => {
    show(withSkills());
    type('/compact');
    assert.equal(status().textContent, 'No skill matches.');
    assert.deepEqual(press('Enter'), { prevented: false, stopped: false });
  });

  it('says why the skills could not be read, and asks again on the next slash', async () => {
    skillsAnswer = { ok: false, message: 'Session has failed; resume it' };
    type('/');
    await waitFor(() => status().textContent === 'Session has failed; resume it', 'the reason');
    type('');
    type('/');
    await waitFor(() => skillLoads.length === 2, 'a second load');
  });

  it('asks for the skills of a session nothing was sent to', async () => {
    show(unstartedState());
    type('/');
    assert.equal(status().textContent, 'Loading skills…');
    await waitFor(() => skillLoads.length > 0, 'a load');
    assert.deepEqual(skillLoads, ['n1']);
    show(unstartedState([{ type: 'skills/loaded', sessionId: 'n1', skills: SKILLS }]));
    assert.deepEqual(names(), ['/code-review [target]', '/deploy', '/review']);
  });

  /** @type {Record<string, AppState>} */
  const elsewhere = {
    'a session that failed': run(
      [{ type: 'stream/sessions', sessions: [summary({ status: 'failed' })] }],
      sessionState(),
    ),
  };
  for (const [name, state] of Object.entries(elsewhere)) {
    it(`offers nothing in ${name}`, () => {
      show(state);
      type('/');
      assert.equal(menu().hidden, true);
      assert.deepEqual(skillLoads, []);
    });
  }
});

describe('earlier messages', () => {
  /** @param {string[]} texts prompts of session s1, oldest first */
  const withPrompts = (texts) =>
    sessionState([
      {
        type: 'stream/events',
        sessionId: 's1',
        entries: texts.map((text, index) => ({
          event: event('user', { uuid: `u${index}`, text }),
          frameId: `log-${index}`,
        })),
      },
    ]);

  /** @param {string} key @param {Record<string, unknown>} [extra] */
  function press(key, extra = {}) {
    const keydown = fakeEvent('keydown', { key, ...extra });
    textarea().dispatchEvent(keydown);
    return keydown.defaultPrevented;
  }

  it('steps back with Up and forward with Down, ending on an empty box', () => {
    show(withPrompts(['first', 'second', 'second', 'third']));
    const seen = [
      'ArrowUp',
      'ArrowUp',
      'ArrowUp',
      'ArrowUp',
      'ArrowDown',
      'ArrowDown',
      'ArrowDown',
    ].map((key) => [press(key), textarea().value]);
    assert.deepEqual(seen, [
      [true, 'third'],
      [true, 'second'],
      [true, 'first'],
      [false, 'first'],
      [true, 'second'],
      [true, 'third'],
      [true, ''],
    ]);
    assert.equal(press('ArrowDown'), false);
    assert.deepEqual(drafts.at(-1), ['s1', '']);
  });

  it('puts the caret at the end of the recalled message and keeps it as the draft', () => {
    show(withPrompts(['run the tests']));
    press('ArrowUp');
    assert.equal(textarea().selectionStart, 'run the tests'.length);
    assert.deepEqual(drafts.at(-1), ['s1', 'run the tests']);
  });

  it('leaves the arrows to the caret once a recalled message is edited', () => {
    show(withPrompts(['first', 'second']));
    press('ArrowUp');
    type('second, but better');
    assert.equal(press('ArrowUp'), false);
    assert.equal(textarea().value, 'second, but better');
  });

  it('never replaces what was typed', () => {
    show(withPrompts(['first']));
    type('a new idea');
    assert.equal(press('ArrowUp'), false);
    assert.equal(textarea().value, 'a new idea');
  });

  it('steps only from the line the key leaves in a recalled message of several lines', () => {
    show(withPrompts(['older', 'line one\nline two']));
    press('ArrowUp');
    textarea().setSelectionRange(textarea().value.length, textarea().value.length);
    assert.equal(press('ArrowUp'), false);
    textarea().setSelectionRange(0, 0);
    assert.equal(press('ArrowUp'), true);
    assert.equal(textarea().value, 'older');
  });

  /** @type {Record<string, Record<string, unknown>>} */
  const ignored = {
    'with Shift': { shiftKey: true },
    'with Alt, which goes to another session': { altKey: true },
    'while composing': { isComposing: true },
  };
  for (const [name, extra] of Object.entries(ignored)) {
    it(`does nothing ${name}`, () => {
      show(withPrompts(['first']));
      assert.equal(press('ArrowUp', extra), false);
      assert.equal(textarea().value, '');
    });
  }

  it('has nothing to recall in a new session', () => {
    show(unstartedState());
    assert.equal(press('ArrowUp'), false);
    assert.equal(textarea().value, '');
  });

  it('starts over in another session', () => {
    show(withPrompts(['first', 'second']));
    press('ArrowUp');
    press('ArrowUp');
    show(
      run(
        [{ type: 'route/changed', value: { view: 'session', id: 'n1' } }],
        withPrompts(['first', 'second']),
      ),
    );
    show(withPrompts(['first', 'second']));
    textarea().value = '';
    press('ArrowUp');
    assert.equal(textarea().value, 'second');
  });
});
