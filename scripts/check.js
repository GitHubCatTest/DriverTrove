#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const skipped = new Set(['node_modules', '.git', 'dist', 'out', 'coverage']);
const files = [];

function visit(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (skipped.has(entry.name)) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) visit(fullPath);
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(fullPath);
  }
}

visit(root);

const failures = [];
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    failures.push({ file, output: `${error.stdout || ''}${error.stderr || ''}${error.message}` });
  }
}

const forbidden = [
  { pattern: /DIIRFLAG_FORCE_INF|INSTALLFLAG_FORCE/, label: 'forced driver installation flags' },
  { pattern: /\/delete-driver[\s\S]{0,120}\/force/, label: 'forced driver deletion' }
];
for (const file of files) {
  if (file === __filename) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const rule of forbidden) {
    if (rule.pattern.test(text)) failures.push({ file, output: `Forbidden unsafe driver operation: ${rule.label}` });
  }
}

const htmlPath = path.join(root, 'renderer', 'index.html');
const appPath = path.join(root, 'renderer', 'app.js');
if (fs.existsSync(htmlPath) && fs.existsSync(appPath)) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const app = fs.readFileSync(appPath, 'utf8');
  const htmlIds = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  const duplicates = htmlIds.filter((id, index) => htmlIds.indexOf(id) !== index);
  if (duplicates.length) {
    failures.push({ file: htmlPath, output: `Duplicate HTML ids: ${[...new Set(duplicates)].join(', ')}` });
  }
  const cacheBlock = app.match(/const ids = \[([\s\S]*?)\];/);
  if (cacheBlock) {
    const cachedIds = [...cacheBlock[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
    const missing = cachedIds.filter(id => !htmlIds.includes(id));
    if (missing.length) {
      failures.push({ file: appPath, output: `Renderer caches missing HTML ids: ${missing.join(', ')}` });
    }
  }
}

if (failures.length) {
  for (const failure of failures) console.error(`\n${path.relative(root, failure.file)}\n${failure.output}`);
  process.exit(1);
}

console.log(`Checked ${files.length} JavaScript files: syntax clean, unsafe force flags absent.`);
