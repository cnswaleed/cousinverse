const _code = (new URLSearchParams(location.search).get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
if (_code) {
  document.getElementById('code').textContent = _code;
  document.getElementById('webapp').href = `/app/?code=${_code}`;
}

fetch('/cousinverse.apk', { method: 'HEAD' })
  .then((response) => response.ok)
  .catch(() => false)
  .then((ready) => (document.getElementById(ready ? 'android' : 'noandroid').hidden = false));

const _testflight = window.COUSINVERSE_TESTFLIGHT || '';
if (_testflight.startsWith('https://testflight.apple.com/')) {
  const _link = document.getElementById('iphone');
  _link.href = _testflight;
  _link.hidden = false;
  document.getElementById('iphoneweb').hidden = true;
}
