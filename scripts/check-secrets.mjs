// A small repository secret scan used by CI and `npm run scan:secrets`.
// It intentionally ignores node_modules, build output and local credential files.
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ignoredDirectories = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  '.vitest',
  'build',
]);
const ignoredFiles = new Set([
  'config/credentials.json',
  'package-lock.json',
]);
const textExtensions = new Set([
  '.ts',
  '.vue',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.html',
  '.css',
  '.xml',
  '.yml',
  '.yaml',
  '.properties',
  '.toml',
  '.sh',
  '.ps1',
]);

const patterns = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z_-]{35}/ },
  {
    name: 'Google OAuth client id',
    regex: /[0-9]{8,}-[a-z0-9_-]{10,}\.apps\.googleusercontent\.com/i,
  },
  { name: 'Google refresh token', regex: /1\/\/[0-9A-Za-z_-]{20,}/ },
  { name: 'Private key', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Client secret assignment', regex: /client_secret\s*[:=]\s*["'][^"']{8,}/i },
];

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) {
        await walk(join(directory, entry.name));
      }
      continue;
    }
    if (!entry.isFile()) continue;
    const full = join(directory, entry.name);
    const rel = relative(root, full).replaceAll('\\', '/');
    if (ignoredFiles.has(rel)) continue;
    if (!textExtensions.has(extname(entry.name))) continue;
    let text;
    try {
      text = await readFile(full, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const pattern of patterns) {
        if (pattern.regex.test(line)) {
          console.error(`${rel}:${index + 1}: possible ${pattern.name}`);
          process.exitCode = 1;
        }
      }
    });
  }
}

console.log('Scanning for accidental credentials...');
await walk(root);
if (process.exitCode) {
  console.error('Secret scan failed. Remove the credential from the repository and rotate it.');
} else {
  console.log('Secret scan passed.');
}
