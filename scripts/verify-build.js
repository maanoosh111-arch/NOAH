import fs from 'fs';
import path from 'path';

const requiredFiles = [
  'server.js',
  'lib/sheets.js',
  'lib/db.js',
  'lib/auth.js',
  'public/index.html',
  'public/chef.html',
  'public/css/styles.css',
  'public/js/shared.js',
  'public/js/store.js',
  'public/js/chef.js',
];

const missing = requiredFiles.filter((f) => !fs.existsSync(path.resolve(process.cwd(), f)));
if (missing.length > 0) {
  console.error('Missing required build files:', missing);
  process.exit(1);
}

console.log('NOAH build verification passed. All vanilla HTML/CSS/JS and Express files present.');
