#!/usr/bin/env node
// Zero-token Cursor fixture behind the `cursor agent` wrapper. Output follows agent 2026.11.22 (2026-11-28).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = join(process.env.XDG_CONFIG_HOME ?? '', 'cursor');
if (!process.env.XDG_CONFIG_HOME) throw new Error('Fixture requires isolated XDG_CONFIG_HOME');
mkdirSync(home, { recursive: true });
const args = process.argv.slice(2).join(' ');
if (args === 'agent login') {
  process.stdout.write(
    'Starting login process...\nAuthenticating with Cursor...\nWaiting for browser authentication...\nOpen a browser and navigate to this link: https://cursor.com/loginDeepControl?challenge=fixture&uuid=00000000-0000-4000-8000-000000000000&mode=login&redirectTarget=cli\n',
  );
  const interval = setInterval(() => {
    if (!existsSync(join(home, 'approve'))) return;
    writeFileSync(join(home, 'authenticated'), 'fixture only, no credential');
    process.stdout.write('Login successful\n');
    clearInterval(interval);
  }, 20);
} else if (args === 'agent status') {
  process.stdout.write(
    existsSync(join(home, 'authenticated'))
      ? '\u2713 Logged in as fixture@example.com\n'
      : 'Not logged in\n',
  );
} else process.exitCode = 1;
