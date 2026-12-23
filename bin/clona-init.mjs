#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInit } from '../lib/installer.mjs';

const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

function printHelp() {
  process.stdout.write(`Clona CLI setup v${pkg.version}

Usage:
  npx github:clonahq/clona-npm init [options]

Options:
  --version TAG        Install a specific clona release tag (default: latest)
  --prefix DIR         Install clona as DIR/clona (default: ~/.local/bin)
  --dest PATH          Install clona at an exact file path
  --skip-skill         Skip agent skill installation
  --verify             Run the live test sandbox check without prompting
  --skip-smoke         Skip the live test sandbox check
  --non-interactive    Never prompt on stdin (reads CLONA_API_KEY from env)
  -h, --help           Show help
  -V, --version        Show package version

Docs: https://clonahq.com/docs/sandboxes
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
    printHelp();
    return 0;
  }
  if (args[0] === '-V' || args[0] === '--version') {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }
  if (args[0] !== 'init') {
    process.stderr.write(`Unknown command "${args[0]}". Run \`npx github:clonahq/clona-npm init\` to install and set up Clona.\n`);
    return 1;
  }

  const res = await runInit(args.slice(1));
  if (res.help) {
    printHelp();
  }
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`clona: ${err.message}\n`);
    process.exitCode = 1;
  });
