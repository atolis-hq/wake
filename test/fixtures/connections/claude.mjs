#!/usr/bin/env node
// Zero-token Claude Code fixture. Output shape follows `claude auth login --claudeai` and
// `claude auth status` from claude 2.1.332 (2026-11-28); the authorize token is a placeholder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.CLAUDE_CONFIG_DIR;
if (!home) throw new Error('Fixture requires isolated CLAUDE_CONFIG_DIR');
mkdirSync(home, { recursive: true });
const args = process.argv.slice(2).join(' ');
if (args === 'auth login --claudeai') {
  process.stdout.write(
    "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?fixture-opaque-token\nPaste code here if prompted > ",
  );
  let input = '';
  process.stdin.on('data', (chunk) => {
    input += chunk;
    if (!input.includes('\n')) return;
    const expected = existsSync(join(home, 'expected-code'))
      ? readFileSync(join(home, 'expected-code'), 'utf8')
      : undefined;
    if (input.trim() === expected) {
      writeFileSync(join(home, 'authenticated'), 'fixture only, no credential');
      process.stdout.write('\nLogin successful.\n');
      process.exit(0);
    }
    process.stdout.write(
      "Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt.\n",
    );
    process.exit(1);
  });
  setInterval(() => {}, 1000);
} else if (args === 'auth status --json') {
  const loggedIn = existsSync(join(home, 'authenticated'));
  process.stdout.write(
    JSON.stringify({
      loggedIn,
      authMethod: loggedIn ? 'claude.ai' : 'none',
      apiProvider: 'firstParty',
    }) + '\n',
  );
} else process.exitCode = 1;
