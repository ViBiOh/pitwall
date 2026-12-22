# Contributing

## Set up

You need Node 26 or newer, `make` and `tmux`. Then:

```sh
npm ci
make check
```

`make check` runs prettier, eslint, shellcheck (skipped with a notice when it is not installed), the type check and every test; run it before opening a pull request, there is no CI to run it for you. Run `make doctor` to see whether a machine can run the server.

## Layout

- `src/server`: the HTTP server, the session layer over the Claude Agent SDK and the command line. Only `src/server/sdk.js` imports the SDK.
- `src/web`: the browser app, plain JavaScript modules without a build step. `files.json` lists what the server serves, except `themes`.
- `src/web/themes`: one folder per theme, read by `src/server/themes.js` at startup (see Adding a theme).
- `src/protocol.js`: every type that crosses the wire. `docs/protocol.md` describes the behavior.
- `scripts/pitwall.sh`: the `make start`, `stop`, `status` and `doctor` logic.
- `test`: `node --test`, with the fake agent in `test/helpers` standing in for Claude Code. No test starts the real SDK, a real tmux or a real server outside a temporary directory.

## Conventions

- Change `src/protocol.js` and `docs/protocol.md` together with the code that uses them.
- Every server limit is a named constant in `src/server/constants.js`.
- Tests are table driven, wait for events instead of sleeping, and clean up what they create.
- Comments say why, never what. Variable names have at least three characters, except the usual `i`, `j`, `k`, `req`, `res` and `err`, `a` and `b` for the two sides of a comparison or swap, and `t` in tests.
- No dependency is added without a discussion: the runtime has one on purpose. The page vendors one file, `src/web/js/vendor/prism.js`, built by `scripts/vendor-prism.sh` from a pinned Prism version: change the version or the languages there and run it again, never edit the file by hand.

Send a pull request with a short description of the problem and how you checked the fix.

## Adding a theme

A theme is a folder `src/web/themes/<id>/` with a `theme.json` and the SVG files it uses, served at `/themes/<id>/<file>.svg`. The id is lowercase letters, digits and dashes, starting with a letter, and `default` is taken by the built in look. Restart the server to pick up a change; no other file needs editing.

`theme.json` fields, all optional except `label`:

- `label`: the name in the picker.
- `productName`: shown instead of pitwall in the top bar and the wordmarks.
- `greeting`: a line under the wordmark on the home view.
- `themeColor`: `#rrggbb` for the browser chrome.
- `wakeWord`: 2 to 30 letters. Once a prompt that contains it, in any case, is sent, the page carries `data-summoned` for `--wake-ms` (2.4 s), which `style` can target with `&[data-summoned] …` and use as an animation duration. The prompt is sent unchanged.
- `wakeReplies`: a list of strings, one of them shown at random on a wake call, in an overlay that does not catch clicks. The overlay holds an empty `.wake-emblem` box above the `.wake-reply` line for `style` to draw, as JARVIS does with its arc reactor. Only with `wakeWord`.
- `style`: CSS as an object, scoped to `:root[data-theme='<id>']` and emitted with CSS nesting. A string is a declaration (custom properties like `--bg` override the colors of `styles.css`), a list of strings is a comma separated value such as a background of several layers, and an object is a nested rule: a selector, or an `@media`, `@supports` or `@container` rule. Images use absolute paths such as `url('/themes/<id>/tree.svg')`.
- Shared by every theme: `--accent-soft`, `--running-soft`, `--warn-soft`, `--danger-soft`, `--diff-add-bg`, `--diff-del-bg`, `--diff-add-mark`, `--diff-del-mark` and `--code-bg` derive from the other colors, so a theme may leave them out, and so do the code colours `--syntax-comment`, `--syntax-keyword`, `--syntax-string`, `--syntax-number`, `--syntax-function`, `--syntax-variable` and `--syntax-punctuation`. `--mascot-content: ''` with `--mascot-url`, `--mascot-home-width` and `--mascot-home-height` draws an SVG next to the wordmarks and on the home view. `--icon-model`, `--icon-effort` and `--icon-mode` are the icons of the model, effort and permission mode selects in the header, `url('/themes/<id>/<file>.svg')` of a 24 by 24 outline drawn as a mask in the text colour, so only its shape counts. A theme that wants a colour icon instead gives `.choice-icon-model`, `.choice-icon-effort` or `.choice-icon-mode` `mask: none` and the SVG as its `background`, as JARVIS does. `--running` and `--running-text`, the colour of work in progress (status dots, the running pill), default to `--accent` and `--accent-text`: a theme whose accent reads as a failure or a warning sets them apart.
- `keyframes`: `{name: {stop: {property: value}}}`. Names are global, so they must be unique among all themes.

Keys and values may not hold `{`, `}`, `;`, `\` or `/*`, and unknown fields are refused: the server does not start with a broken theme, and `test/server/themes.test.js` loads every shipped theme. Do not give `.topbar` a property that starts a stacking context (`backdrop-filter`, `filter`, `transform`, `opacity` below 1, `isolation`): its popovers would then stack under the transcript. Copy one of the existing themes to start.
