import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] || '/app');

async function insertAt(path, marker, replacement) {
  const file = resolve(root, path);
  const source = await readFile(file, 'utf8');
  if (source.includes(replacement)) return;
  if (source.split(marker).length !== 2) throw new Error(`Unexpected upstream structure in ${path}`);
  await writeFile(file, source.replace(marker, replacement));
}

await insertAt('ui/server/routes/auth.js', 'const router = express.Router();',
  "import oidcRoutes from '../identity/router.mjs';\n\nconst router = express.Router();\nrouter.use('/oidc', oidcRoutes);");

await insertAt('ui/dist/index.html', '</head>',
  '<script defer src="/api/auth/oidc/link.js"></script>\n</head>');

// Historical OIDC rows carry a synthetic placeholder hash. Only a password
// explicitly enrolled by that verified identity can enter native bcrypt login.
await insertAt('ui/server/routes/auth.js', 'if (!user) {',
  'if (!user || (user.oidc_sub != null && user.lazycat_password_enrolled !== 1)) {');
