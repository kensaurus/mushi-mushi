/*
 * FILE: apps/admin/legacy-origin/sw.js
 * PURPOSE: Retires the console's service worker on its OLD address
 *          (https://kensaur.us/mushi-mushi/admin/, scope /mushi-mushi/admin/).
 *
 * The console moved to its own origin (ADR 0091). Browsers that ran the old
 * console still have its service worker, which serves the old app from its
 * cache. On its next update check the browser fetches this file instead. It
 * takes over at once, deletes the console's caches, unregisters itself and
 * reloads the open console tabs, which then get the network page that clears
 * the old storage and forwards to the new address (legacy-redirect.js).
 * It has no fetch handler, so nothing is served from a cache any more.
 */
self.addEventListener('install', function () {
  self.skipWaiting()
})

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (async function () {
      try {
        var names = await caches.keys()
        await Promise.all(
          names
            .filter(function (n) {
              return n.indexOf('mushi-admin-shell-') === 0 || n === 'mushi-share'
            })
            .map(function (n) {
              return caches.delete(n)
            }),
        )
      } catch (e) {
        /* nothing cached */
      }
      try {
        await self.clients.claim()
      } catch (e) {
        /* reload below still reaches the tabs this worker controls */
      }
      await self.registration.unregister()
      var windows = await self.clients.matchAll({ type: 'window' })
      await Promise.all(
        windows.map(function (client) {
          return client.navigate(client.url).catch(function () {
            return null
          })
        }),
      )
    })(),
  )
})
