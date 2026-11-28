#!/usr/bin/env node
// Zero-token Copilot fixture. Device output follows copilot 1.0.117 (2026-11-28); the code is a placeholder.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.COPILOT_HOME;
if (!home) throw new Error('Fixture requires isolated COPILOT_HOME');
mkdirSync(home, { recursive: true });
if (process.argv.slice(2).join(' ') === 'login --device-code') {
  process.stdout.write(
    'To authenticate, visit https://github.com/login/device and enter code ABCD-1234\nWaiting for authorization...\n',
  );
  process.stderr.write(
    'Failed to open browser. Please visit https://github.com/login/device and enter the code ABCD-1234 manually.\n',
  );
  const interval = setInterval(() => {
    if (!existsSync(join(home, 'approve'))) return;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        lastLoggedInUser: { host: 'https://github.com', login: 'copilot-fixture' },
      }),
    );
    process.stdout.write('Signed in successfully.\n');
    clearInterval(interval);
  }, 20);
} else process.exitCode = 1;
