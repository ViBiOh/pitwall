import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGE_PREFIX = 'claude-agent-sdk-';
const BINARY_FILES = ['claude', 'claude.exe'];

/**
 * @param {unknown} list an os, cpu or libc list of a package.json
 * @param {string} value
 */
const allows = (list, value) => !Array.isArray(list) || list.length === 0 || list.includes(value);

const checkout = process.argv[2] ?? '';
const scope = join(checkout, 'node_modules', '@anthropic-ai');
const header = /** @type {{header: {glibcVersionRuntime?: string}}} */ (
  /** @type {unknown} */ (process.report.getReport())
).header;

let libc = null;
if (process.platform === 'linux') {
  libc = header.glibcVersionRuntime ? 'glibc' : 'musl';
}

/** @type {string[]} */
let names = [];
try {
  names = readdirSync(scope).sort();
} catch {
  // no node_modules: only the platform line is printed
}

console.log(`${process.platform}-${process.arch}`);

for (const name of names) {
  if (!name.startsWith(PACKAGE_PREFIX)) {
    continue;
  }

  let meta;
  try {
    meta = JSON.parse(readFileSync(join(scope, name, 'package.json'), 'utf8'));
  } catch {
    continue;
  }

  const hasBinary = BINARY_FILES.some((file) => existsSync(join(scope, name, file)));
  if (
    hasBinary &&
    allows(meta.os, process.platform) &&
    allows(meta.cpu, process.arch) &&
    (libc === null || allows(meta.libc, libc))
  ) {
    console.log(name);
    break;
  }
}
