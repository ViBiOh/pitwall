/**
 * The shape Claude Code itself gives a `!` command in the conversation: the command in
 * <bash-input>, then its output in <bash-stdout> and <bash-stderr>. pitwall sends both parts in
 * one message; Claude Code sends them as two.
 */

// Nothing is escaped, so Claude reads the output as printed. A tag only ends a part where the
// shape goes on after it, so a command or an output that holds the text of a tag still reads back.
const INPUT_RE = /^<bash-input>([\s\S]*?)<\/bash-input>\s*((?:<bash-std(?:out|err)>[\s\S]*)?)$/;
const OUTPUT_RE =
  /^(?:<bash-stdout>([\s\S]*)<\/bash-stdout>)?\s*(?:<bash-stderr>([\s\S]*)<\/bash-stderr>)?\s*$/;

/**
 * @param {string} command
 * @param {{stdout: string, stderr: string}} output
 * @returns {{type: 'text', text: string}[]}
 */
export function shellContent(command, { stdout, stderr }) {
  return [
    { type: 'text', text: `<bash-input>${command}</bash-input>` },
    {
      type: 'text',
      text: `<bash-stdout>${stdout}</bash-stdout><bash-stderr>${stderr}</bash-stderr>`,
    },
  ];
}

/**
 * @param {string} text
 * @returns {{stdout: string, stderr: string} | null}
 */
function readOutput(text) {
  const found = OUTPUT_RE.exec(text);
  if (!found || (found[1] === undefined && found[2] === undefined)) {
    return null;
  }
  return { stdout: found[1] ?? '', stderr: found[2] ?? '' };
}

/**
 * @param {string} text the text of a transcript user message
 * @returns {{command: string | null, output: {stdout: string, stderr: string} | null} | null}
 *   null for any other message; command is null for an output that came as a message of its own
 */
export function parseShellText(text) {
  const trimmed = text.trim();
  const input = INPUT_RE.exec(trimmed);
  if (!input) {
    const output = readOutput(trimmed);
    return output && { command: null, output };
  }
  const rest = input[2];
  if (rest === '') {
    return { command: input[1], output: null };
  }
  const output = readOutput(rest);
  return output && { command: input[1], output };
}
