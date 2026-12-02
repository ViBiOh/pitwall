#!/usr/bin/env node
const MIN_NODE_MAJOR = 26;
const SHUTDOWN_BACKSTOP_MS = 3_000;

// Checked before anything else is loaded: a source file that an older Node cannot parse would
// otherwise fail with a syntax error that says nothing about the version
const major = Number(process.versions.node.split('.')[0]);
if (major < MIN_NODE_MAJOR) {
  process.stderr.write(
    `pitwall needs Node ${MIN_NODE_MAJOR} or newer; this is Node ${process.versions.node}\n`,
  );
  process.exit(1);
}

const { main } = await import('../src/server/main.js');
const code = await main(process.argv.slice(2));
process.exitCode = code;
// Anything still holding the event loop open, such as a Claude Code process that ignores its
// pipe closing, must not keep a stopped server alive
setTimeout(() => process.exit(code), SHUTDOWN_BACKSTOP_MS).unref();
