// Builds the web version for iPhones into ../web/public/app.  Run:  node build-web.mjs
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const _out = path.resolve('../web/public/app');
execSync(`npx expo export --platform web --output-dir "${_out}"`, { stdio: 'inherit', env: { ...process.env, WEB_APP: '1' } });

// A folder called node_modules is often skipped when people copy projects, and the icons are in it.
fs.cpSync(path.join(_out, 'assets/node_modules'), path.join(_out, 'assets/lib'), { recursive: true });
fs.rmSync(path.join(_out, 'assets/node_modules'), { recursive: true });
const _scripts = path.join(_out, '_expo/static/js/web');
for (const _name of fs.readdirSync(_scripts)) {
  const _file = path.join(_scripts, _name);
  fs.writeFileSync(_file, fs.readFileSync(_file, 'utf8').replaceAll('assets/node_modules/', 'assets/lib/'));
}
console.log(`Ready: ${_out}`);
