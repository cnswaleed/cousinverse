import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_ID = 'com.tss.thecousinverse';

/** On Google Cloud the settings come from deploy.ps1; on an own server from config.json. */
export function loadConfig(env = process.env) {
  if (env.K_SERVICE) {
    return {
      cloud: { projectId: env.PROJECT_ID, bucket: env.BUCKET },
      port: Number(env.PORT) || 8080,
      host: '0.0.0.0',
      familyName: 'The Cousinverse',
      publicUrl: env.PUBLIC_URL || '',
      webOrigins: [`https://${env.PROJECT_ID}.web.app`, `https://${env.PROJECT_ID}.firebaseapp.com`],
      apns: { key: env.APNS_KEY, keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID, bundleId: BUNDLE_ID },
    };
  }
  const _file = path.join(ROOT, 'config.json');
  if (!fs.existsSync(_file)) fs.copyFileSync(path.join(ROOT, 'config.example.json'), _file);
  const _raw = JSON.parse(fs.readFileSync(_file, 'utf8').replace(/^\uFEFF/, ''));
  return {
    port: 4600,
    host: '127.0.0.1',
    familyName: 'The Cousinverse',
    publicUrl: '',
    webOrigins: [],
    webDir: path.resolve(ROOT, '..', 'web', 'public'),
    ..._raw,
    dataDir: path.resolve(ROOT, _raw.dataDir || 'data'),
  };
}
