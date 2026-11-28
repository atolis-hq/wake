#!/usr/bin/env node
// Zero-token Antigravity fixture. Prompts follow agy 1.5.19 print-mode sign-in (2026-11-28).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = join(process.env.HOME ?? '', '.gemini', 'antigravity-cli');
mkdirSync(home, { recursive: true });
const args = process.argv.slice(2).join(' ');
if (args === '--print /help') {
  process.stdout.write(
    'Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fixture&code_challenge=fixture&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code\n\nWaiting for authentication (timeout 60s)...\nOr, paste the authorization code here and press Enter: ',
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
      process.exit(0);
    }
    process.stderr.write('Error: authentication failed\n');
    process.exit(1);
  });
  setInterval(() => {}, 1000);
} else if (args === 'models') {
  if (existsSync(join(home, 'authenticated')))
    process.stdout.write('Fetching available models...\nfixture-model\n');
  else {
    process.stderr.write(
      'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n',
    );
    process.exitCode = 1;
  }
} else process.exitCode = 1;
