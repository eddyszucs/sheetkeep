// Builds the Manifest V3 extension and writes the per-cloner OAuth client id
// into dist/manifest.json. Fails loudly when config/credentials.json is absent
// or still contains the example placeholder.
import { readFile, writeFile, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = resolve(root, 'apps/extension');
const credentialsPath = resolve(root, 'config/credentials.json');
const manifestPath = resolve(extensionDir, 'manifest.json');
const distManifestPath = resolve(extensionDir, 'dist/manifest.json');

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readJson(path, label) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new Error(`${label} is missing: ${path}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${label} is not valid JSON: ${path}`);
  }
}

const allowPlaceholder = process.argv.includes('--allow-placeholder');
let credentials = {};
try {
  credentials = await readJson(credentialsPath, 'OAuth credentials');
} catch (error) {
  if (!allowPlaceholder) throw error;
}
let clientId = String(
  credentials.clientId ?? credentials.chromeExtensionClientId ?? '',
).trim();

const needsPlaceholder =
  !clientId || clientId.includes('REPLACE_WITH') || clientId === 'REPLACED_AT_BUILD';

if (needsPlaceholder) {
  if (!allowPlaceholder) {
    throw new Error(
      'config/credentials.json must contain your Chrome Extension OAuth client id. ' +
        'Copy config/credentials.example.json and replace clientId. See README.md.',
    );
  }
  clientId = 'REPLACED_AT_BUILD';
  console.warn(
    'Building with a placeholder client id. This build is only for discovering the ' +
      'unpacked extension id; Google sign-in will not work until you rebuild with ' +
      'config/credentials.json.',
  );
}

if (clientId !== 'REPLACED_AT_BUILD' && !clientId.endsWith('.apps.googleusercontent.com')) {
  throw new Error(
    'The client id in config/credentials.json does not look like a Google OAuth client id ' +
      '(*.apps.googleusercontent.com).',
  );
}

const manifest = await readJson(manifestPath, 'Extension manifest');
const packageJson = await readJson(resolve(extensionDir, 'package.json'), 'Extension package.json');
manifest.version = packageJson.version;
manifest.oauth2 = {
  ...(manifest.oauth2 ?? {}),
  client_id: clientId,
};

console.log('Building extension...');
await build({ configFile: resolve(extensionDir, 'vite.config.ts') });

const distPopupPath = resolve(extensionDir, 'dist/popup.html');
if (!(await exists(distPopupPath))) {
  throw new Error('The build finished without producing dist/popup.html.');
}
await writeFile(distManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

const builtManifest = await readJson(distManifestPath, 'Built manifest');
if (builtManifest.oauth2?.client_id !== clientId) {
  throw new Error('The built manifest does not contain the expected client id.');
}

console.log(`Extension built at ${resolve(extensionDir, 'dist')}`);
console.log('Load it from chrome://extensions with "Load unpacked".');
