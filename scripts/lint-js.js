import { execFileSync } from 'child_process';

const files = [
  'server.js',
  'lib/sheets.js',
  'lib/db.js',
  'lib/auth.js',
  'public/js/shared.js',
  'public/js/store.js',
  'public/js/chef.js',
];

for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

console.log('Syntax check passed for all JS modules.');
