#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.CODEX_HOME;
if (!home) throw new Error('Fixture requires isolated CODEX_HOME');
mkdirSync(home, { recursive: true });
const args = process.argv.slice(2);
if (args.join(' ') === 'login --device-auth') {
  process.stderr.write('Welcome to Codex [v0.172.0]\nhttps://auth.openai.com/codex/device\n');
  setTimeout(
    () =>
      process.stderr.write(
        'Enter this one-time code (expires in 15 minutes)\n\u001b[94mABCD-12345\u001b[0m\n',
      ),
    10,
  );
  const interval = setInterval(() => {
    if (existsSync(join(home, 'approve'))) {
      writeFileSync(join(home, 'authenticated'), 'fixture only, no credential');
      process.stderr.write('Successfully logged in\n');
      clearInterval(interval);
    }
  }, 20);
} else if (args.join(' ') === 'login status') {
  const loggedIn = existsSync(join(home, 'authenticated'));
  process.stderr.write(loggedIn ? 'Logged in using ChatGPT\n' : 'Not logged in\n');
  process.exitCode = loggedIn ? 0 : 1;
} else {
  process.exitCode = 1;
}
