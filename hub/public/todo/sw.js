// Retires the service worker this address used before it became a Home Hub module.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  await self.clients.claim();
  const scope = self.registration.scope;
  for (const key of await caches.keys()) if (key.includes(scope)) await caches.delete(key);
  const windows = await self.clients.matchAll({ type: 'window' });
  await self.registration.unregister();
  await Promise.all(windows.map(client => client.navigate(client.url).catch(() => undefined)));
})()));
