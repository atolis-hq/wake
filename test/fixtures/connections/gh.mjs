#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Permanent zero-token CLI fake. Authentication requires an explicit fixture approval.
const config = process.env.GH_CONFIG_DIR;
if (!config) throw new Error('Fixture requires isolated GH_CONFIG_DIR');
mkdirSync(config, { recursive: true });
const args = process.argv.slice(2);
const authenticated = () => existsSync(join(config, 'authenticated'));
if (args[0] === 'auth' && args[1] === 'login') {
  process.stderr.write('! First copy your one-time co');
  setTimeout(() => {
    process.stderr.write(
      'de: ABCD-1234\nOpen this URL to continue in your web browser: https://github.com/login/device\n',
    );
  }, 10);
  const interval = setInterval(() => {
    if (existsSync(join(config, 'approve'))) {
      writeFileSync(join(config, 'authenticated'), 'fixture identity, no real credential');
      clearInterval(interval);
    }
  }, 20);
} else if (args[0] === 'auth' && args[1] === 'status') {
  console.log(
    JSON.stringify({
      hosts: authenticated() ? { 'github.com': [{ active: true, state: 'success' }] } : {},
    }),
  );
} else if (args[0] === 'auth' && args[1] === 'setup-git') {
  writeFileSync(join(config, 'git-configured'), 'yes');
} else if (args[0] === 'api' && args[1] === 'user' && authenticated()) {
  console.log(JSON.stringify({ login: 'wake-fixture', id: 123 }));
} else {
  process.stderr.write('fixture authentication unavailable');
  process.exitCode = 1;
}
