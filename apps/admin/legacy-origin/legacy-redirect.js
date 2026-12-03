/*
 * FILE: apps/admin/legacy-origin/legacy-redirect.js
 * PURPOSE: Served at the console's OLD address, https://kensaur.us/mushi-mushi/admin/*
 *          (every path there rewrites to index.html, which loads this file).
 *
 * The console moved to its own origin (ADR 0091) because kensaur.us is shared
 * with other apps, and a script on any of them could read the console's
 * sign-in from this origin's storage. This page:
 *   1. removes the console's own storage from the old origin: the Supabase
 *      session for Mushi's project (and a self-hosted backend the user set
 *      up), the saved-accounts list with its refresh tokens, and the
 *      console's own preference keys. Other apps on kensaur.us keep theirs:
 *      only the listed console keys go, never a blanket `sb-*` or `mushi*`;
 *   2. unregisters the console's service worker and deletes its caches;
 *   3. sends the visitor to the same page on the console's origin. It never
 *      carries a session over: a sign-in token in the address is dropped,
 *      and an old sign-in link that needs this origin's stored code asks the
 *      visitor to sign in again.
 *
 * Plain script, no build step, no dependencies. Tests evaluate it with
 * globalThis.__MUSHI_LEGACY_NO_AUTORUN__ set (src/lib/legacyOrigin.test.ts).
 */
;(function (root) {
  'use strict'

  var CONSOLE_ORIGIN = 'https://mushi.kensaur.us'
  var LEGACY_PREFIX = '/mushi-mushi/admin'
  /** Mushi Cloud's Supabase project; supabase-js stores `sb-<ref>-auth-token*`. */
  var CLOUD_PROJECT_REF = 'dxptnwrhwsqckaftyymj'

  /** The console's own localStorage keys (apps/admin/src). */
  var CONSOLE_KEYS = [
    'mushi:accounts',
    'mushi:active_org_id',
    'mushi:active_project_id',
    'mushi:active_project_group',
    'mushi:project_scope',
    'mushi:has_any_project',
    'mushi:last_project_by_org',
    'mushi:project_team_by_id',
    'mushi:team_name_by_id',
    'mushi:auth:event',
    'mushi:login:last_email',
    'mushi:recent:entities:v1',
    'mushi:palette:recent:v1',
    'mushi:activity:last-seen:v1',
    'mushi:whats-new:last-seen:v1',
    'mushi:tour-v1-completed',
    'mushi:ask-mushi-intro-seen:v1',
    'mushi:fix-handoff-lane',
    'mushi:pageHero:collapsed:v1',
    'mushi:focusMode:v1',
    'mushi:health:judge-freshness-ts',
    'mushi:labs',
    'mushi_labs',
    'mushi:pagehelp:always-open',
    'mushi:visited',
    'mushi:sidebarCollapsed:v1',
    'mushi:density:v1',
    'mushi:table-density:v1',
    'mushi:theme:v1',
    'mushi:portfolio:view',
    'mushi:setupGuide:v1',
    'mushi:debug',
    'mushi_selected_client',
    'mushi_signup_meta',
    'mushi_admin_instance_mode',
    'mushi_admin_supabase_url',
    'mushi_admin_supabase_anon_key',
    'mushi.explore.hintSeen',
    'mushi.graph.hintSeen',
  ]

  /** Console keys that carry an id suffix. */
  var CONSOLE_KEY_PREFIXES = [
    'mushi:needs-you-seen:',
    'mushi:merge-queue-nonempty:',
    'mushi:pagehelp:dismissed:',
  ]

  /** Console session-storage keys (per tab, but cleared all the same). */
  var CONSOLE_SESSION_PREFIXES = [
    'mushi:github-grant:',
    'mushi:github-finish:',
    'mushi:diagnosis-viewed',
    'mushi:slack-install-unavailable',
  ]

  /** Cache Storage names the console's service worker used (apps/admin/src/sw.ts). */
  function isConsoleCache(name) {
    return name.indexOf('mushi-admin-shell-') === 0 || name === 'mushi-share'
  }

  function refFromUrl(raw) {
    try {
      var host = new URL(String(raw)).hostname
      return host ? host.split('.')[0] : null
    } catch (e) {
      return null
    }
  }

  /** Supabase project refs whose sessions belong to the console. */
  function consoleProjectRefs(storage) {
    var refs = [CLOUD_PROJECT_REF]
    try {
      var custom = storage.getItem('mushi_admin_supabase_url')
      var ref = custom ? refFromUrl(custom) : null
      if (ref && refs.indexOf(ref) === -1) refs.push(ref)
    } catch (e) {
      /* storage blocked */
    }
    return refs
  }

  function isConsoleKey(key, refs) {
    if (CONSOLE_KEYS.indexOf(key) !== -1) return true
    for (var i = 0; i < CONSOLE_KEY_PREFIXES.length; i++) {
      if (key.indexOf(CONSOLE_KEY_PREFIXES[i]) === 0) return true
    }
    for (var j = 0; j < refs.length; j++) {
      // sb-<ref>-auth-token, -auth-token-code-verifier, -auth-token-user, chunked .0/.1
      if (key.indexOf('sb-' + refs[j] + '-auth-token') === 0) return true
    }
    return false
  }

  function storageKeys(storage) {
    var keys = []
    for (var i = 0; i < storage.length; i++) {
      var k = storage.key(i)
      if (k !== null) keys.push(k)
    }
    return keys
  }

  /** Remove the console's keys from localStorage (and its session keys). Returns what went. */
  function clearConsoleStorage(local, session) {
    var removed = []
    if (local) {
      var refs = consoleProjectRefs(local)
      var keys = storageKeys(local)
      for (var i = 0; i < keys.length; i++) {
        if (isConsoleKey(keys[i], refs)) {
          local.removeItem(keys[i])
          removed.push(keys[i])
        }
      }
    }
    if (session) {
      var skeys = storageKeys(session)
      for (var j = 0; j < skeys.length; j++) {
        for (var p = 0; p < CONSOLE_SESSION_PREFIXES.length; p++) {
          if (skeys[j].indexOf(CONSOLE_SESSION_PREFIXES[p]) === 0) {
            session.removeItem(skeys[j])
            removed.push(skeys[j])
            break
          }
        }
      }
    }
    return removed
  }

  var TOKEN_HASH_RE = /(^|[#&])(access_token|refresh_token|provider_token|provider_refresh_token)=/
  var PKCE_CODE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  /**
   * Where to send the visitor, or null when they must sign in again.
   * `loc` is { pathname, search, hash }.
   */
  function destination(loc) {
    var path = String(loc.pathname || '/')
    if (path === LEGACY_PREFIX || path.indexOf(LEGACY_PREFIX + '/') === 0) {
      path = path.slice(LEGACY_PREFIX.length)
    } else if (path.indexOf('/mushi-mushi/') === 0) {
      path = '/'
    }
    if (!path || path.charAt(0) !== '/') path = '/' + path
    if (path.indexOf('//') === 0) path = '/'
    if (path === '/index.html') path = '/'

    var params = new URLSearchParams(String(loc.search || ''))
    // A Supabase PKCE `code` (a UUID) can only be exchanged with the verifier
    // stored on this old origin, which we just removed: the visitor signs in
    // again. Other codes (the CLI's ABCD-1234 sign-in code, integration
    // callbacks) pass through.
    if (PKCE_CODE_RE.test(params.get('code') || '')) return null
    var search = params.toString()

    // Never carry a session over in the address.
    var hash = String(loc.hash || '')
    if (TOKEN_HASH_RE.test(hash)) hash = ''

    return CONSOLE_ORIGIN + path + (search ? '?' + search : '') + hash
  }

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise(function (resolve) {
        setTimeout(resolve, ms)
      }),
    ])
  }

  function clearWorkersAndCaches(win) {
    var tasks = []
    var nav = win.navigator
    if (nav && nav.serviceWorker && nav.serviceWorker.getRegistrations) {
      tasks.push(
        nav.serviceWorker.getRegistrations().then(function (regs) {
          return Promise.all(
            regs
              .filter(function (r) {
                return String(r.scope || '').indexOf(LEGACY_PREFIX + '/') !== -1
              })
              .map(function (r) {
                return r.unregister()
              }),
          )
        }),
      )
    }
    if (win.caches && win.caches.keys) {
      tasks.push(
        win.caches.keys().then(function (names) {
          return Promise.all(
            names.filter(isConsoleCache).map(function (n) {
              return win.caches.delete(n)
            }),
          )
        }),
      )
    }
    return withTimeout(
      Promise.all(tasks).catch(function () {
        return null
      }),
      1500,
    )
  }

  function run(win) {
    var local = null
    var session = null
    try {
      local = win.localStorage
    } catch (e) {
      /* blocked */
    }
    try {
      session = win.sessionStorage
    } catch (e) {
      /* blocked */
    }
    try {
      clearConsoleStorage(local, session)
    } catch (e) {
      /* keep going: the redirect matters more */
    }
    var target = destination(win.location)
    var doc = win.document
    var link = doc && doc.getElementById('next')
    if (target === null) {
      target = CONSOLE_ORIGIN + '/login'
      var note = doc && doc.getElementById('signin-again')
      if (note) note.hidden = false
      if (link) link.setAttribute('href', target)
      return clearWorkersAndCaches(win)
    }
    if (link) link.setAttribute('href', target)
    return clearWorkersAndCaches(win).then(function () {
      win.location.replace(target)
    })
  }

  var api = {
    CONSOLE_ORIGIN: CONSOLE_ORIGIN,
    LEGACY_PREFIX: LEGACY_PREFIX,
    CLOUD_PROJECT_REF: CLOUD_PROJECT_REF,
    isConsoleCache: isConsoleCache,
    consoleProjectRefs: consoleProjectRefs,
    isConsoleKey: isConsoleKey,
    clearConsoleStorage: clearConsoleStorage,
    destination: destination,
    run: run,
  }
  root.MushiLegacyOrigin = api
  if (!root.__MUSHI_LEGACY_NO_AUTORUN__ && typeof window !== 'undefined') run(window)
})(typeof globalThis !== 'undefined' ? globalThis : this)
