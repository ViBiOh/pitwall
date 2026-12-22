import { STRIPPED_ENV } from '../src/server/env.js';

console.log(STRIPPED_ENV.map((name) => `-u ${name}`).join(' '));
