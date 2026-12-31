const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page behind the invite link that cousins post in the WhatsApp group. */
export function joinPage({ name, code, hasApk, testflight }) {
  const _iphone = /^https:\/\/testflight\.apple\.com\//.test(testflight || '')
    ? `<a class="btn" href="${escape(testflight)}">Get it for iPhone</a>`
    : '<p class="soon">iPhone: ask the admin for a TestFlight invite.</p>';
  const _android = hasApk
    ? '<a class="btn" href="/download/cousinverse.apk">Get it for Android</a>'
    : '<p class="soon">Android: the admin has not uploaded the app yet.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Join ${escape(name)}</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#005B63;color:#fff;font:17px/1.5 system-ui,sans-serif}
main{width:min(400px,calc(100% - 48px));padding:32px 0}
h1{font-size:34px;line-height:1.1;margin:0 0 8px}
.code{font:700 34px/1 ui-monospace,Consolas,monospace;letter-spacing:4px;background:#00474E;border-radius:14px;padding:20px;margin:20px 0;text-align:center}
.btn{display:block;background:#FFB81C;color:#14213A;font-weight:700;text-align:center;text-decoration:none;border-radius:14px;padding:16px;margin:12px 0}
.soon{color:#CDE6E8}
</style></head><body><main>
<h1>Join ${escape(name)}</h1><p>Install the app, choose “I'm new here”, and enter this invite code.</p>
<div class="code">${escape(code || 'Ask a cousin')}</div>${_android}${_iphone}</main></body></html>`;
}
