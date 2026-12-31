import fs from 'node:fs';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.apk': 'application/vnd.android.package-archive',
};
const HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; media-src blob:; " +
    "connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-cache',
};

// The phone app as a web page: it sets styles from script and handles pictures as blobs.
const APP_HEADERS = {
  ...HEADERS,
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data:; " +
    "media-src blob:; connect-src 'self' blob: data:; worker-src 'self'; manifest-src 'self'; form-action 'none'; " +
    "frame-ancestors 'none'; base-uri 'none'",
};

/** Lists every file of the web version once, so requests can only ever match one of these. */
function listFiles(folder) {
  const _files = new Map();
  if (!fs.existsSync(folder)) return _files;
  for (const _entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!_entry.isFile() || !TYPES[path.extname(_entry.name)]) continue;
    const _file = path.join(_entry.parentPath, _entry.name);
    _files.set(`/app/${path.relative(folder, _file).split(path.sep).join('/')}`, _file);
  }
  return _files;
}

/** Serves web/public next to the API on an own server. Answers false when the request is not for the website. */
export function createWebsite({ webDir, testflightLink }) {
  if (!webDir || !fs.existsSync(webDir)) return async () => false;
  const _testflight = /^https:\/\/testflight\.apple\.com\/[\w/]+$/.test(testflightLink || '') ? testflightLink : '';

  const _app = listFiles(path.join(webDir, 'app'));

  return async (req, res, pathname) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    if (pathname === '/app') {
      res.writeHead(302, { location: '/app/' }).end();
      return true;
    }
    const _appFile = _app.get(pathname === '/app/' ? '/app/index.html' : pathname);
    if (_appFile) {
      // Files with a fingerprint in their name never change.
      const _fixed = /[.-][0-9a-f]{32}\.\w+$/.test(_appFile);
      res.writeHead(200, {
        ...APP_HEADERS,
        'content-type': TYPES[path.extname(_appFile)],
        ...(_fixed && { 'cache-control': 'public, max-age=31536000, immutable' }),
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(_appFile).on('error', () => res.destroy()).pipe(res);
      return true;
    }
    const _name = { '/': 'index.html', '/join': 'join.html' }[pathname] ?? pathname.slice(1);
    // Plain names only, so no request can reach outside the folder.
    if (!/^[\w-]+\.[a-z]+$/.test(_name) || !TYPES[path.extname(_name)]) return false;
    const _head = { ...HEADERS, 'content-type': TYPES[path.extname(_name)] };

    if (_name === 'config.js') {
      // The website and the API share one address here, so the address stays empty.
      const _script = `window.COUSINVERSE_API = '';\nwindow.COUSINVERSE_TESTFLIGHT = '${_testflight}';\n`;
      res.writeHead(200, _head).end(req.method === 'HEAD' ? undefined : _script);
      return true;
    }
    const _file = path.join(webDir, _name);
    const _stat = await fs.promises.stat(_file).catch(() => null);
    if (!_stat?.isFile()) return false;
    res.writeHead(200, { ..._head, 'content-length': _stat.size });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(_file).on('error', () => res.destroy()).pipe(res);
    return true;
  };
}
