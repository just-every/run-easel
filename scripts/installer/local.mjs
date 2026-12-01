import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { easelPortability } from './portability.mjs';
import * as model from './ui/seed.mjs';

export { selectLocalState };
const brandingPath = root => join(root, 'src/branding.json');
const readBranding = async root => JSON.parse(await readFile(brandingPath(root), 'utf8'));

const lifecycle = operatorInstaller({
 database: 'easel', features: model.features,
 async prepare({ root, input, store }) {
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  const branding = await readBranding(root);
  const name = input.APP_NAME ?? branding.name;
  const primaryColor = input.PRIMARY_COLOR ?? branding.primaryColor;
  if (name === branding.name && primaryColor === branding.primaryColor) return;
  await store.step('Saving application branding');
  await writeFile(brandingPath(root), JSON.stringify({ ...branding, name, primaryColor }, null, 2) + '\n');
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: ownerDeploy('deploy.json', lifecycle),
 mailOffSignIn: 'rer signin',
 portability: easelPortability,
 // The run site (run-easel.com): rer build --site writes dist/site from src/site/pages.tsx.
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'] },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const branding = await readBranding(root); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
