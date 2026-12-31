// Shows a notification when a cousin talks or writes while the web app is closed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let _data = {};
  try {
    _data = event.data.json();
  } catch {}
  event.waitUntil(
    self.registration.showNotification(_data.title || 'The Cousinverse', {
      body: _data.body || '',
      icon: '/app/icon-192.png',
      tag: _data.talkId ? `talk-${_data.talkId}` : undefined,
      data: { tab: _data.tab || 'walkie', talkId: _data.talkId || 0, name: _data.title || '' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const _data = event.notification.data;
  event.waitUntil(
    (async () => {
      const _open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const _client = _open.find((one) => new URL(one.url).pathname.startsWith('/app'));
      if (_client) {
        _client.postMessage(_data);
        return _client.focus();
      }
      const _query = new URLSearchParams({ tab: _data.tab, talk: _data.talkId, name: _data.name });
      return self.clients.openWindow(`/app/?${_query}`);
    })(),
  );
});
