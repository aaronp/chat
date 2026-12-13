#!/usr/bin/env node
// Entry point for the `chat` command. The interactive client arrives in the next task; for now: usage.
import { parseArgs } from './args.mjs';

const USAGE = `usage:
  chat new [room] [--code <c>] [--name <n>]
  chat join <link|room> [--code <c>] [--name <n>]
  chat say <link|room> <text|-> [--code <c>] [--name <n>]
options on every command: --server <ws url>  --db <name>  --page <url>`;

const a = parseArgs(process.argv.slice(2));
if (a.error) { console.error(`chat: ${a.error}\n${USAGE}`); process.exit(2); }
if (a.cmd === 'help') console.log(USAGE);
else if (a.cmd === 'version') console.log('0.1.0');
else { console.error('chat: not wired up yet'); process.exit(1); }
