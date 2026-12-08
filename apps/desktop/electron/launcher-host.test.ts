import assert from 'node:assert/strict'

import { test } from 'vitest'

import { sanitizeConnectionProfiles } from './connection-profiles'
import { launcherHost, launcherHostLabel, launcherMarkerFor, launcherReachRefusal } from './launcher-host'

// #164174: a plugin's launcher is a process on ONE computer behind a loopback
// address. Over SSH that address is true on the host, so the route records the
// connection it was made on and is only dialled through it.

const STATION = { host: 'station', mode: 'ssh' as const, port: 2222, user: 'me' }

test('a local connection puts the launcher on this computer', () => {
  const host = launcherHost(null)

  assert.deepEqual(host, { kind: 'local' })
  assert.deepEqual(launcherMarkerFor(host, 'openshell'), { plugin: 'openshell' })
})

test('an SSH connection puts the launcher on that host, named the way a dialog names it', () => {
  const host = launcherHost({ kind: 'ssh', source: 'settings', ssh: STATION })

  assert.deepEqual(host, { kind: 'ssh', label: 'me@station', ssh: STATION })
  assert.deepEqual(launcherMarkerFor(host, 'openshell'), { plugin: 'openshell', ssh: STATION })
  assert.equal(launcherHostLabel({ host: 'station' }), 'station')
})

test('the launcher marker a switch writes survives the connection.json read', () => {
  const host = launcherHost({ kind: 'ssh', source: 'settings', ssh: STATION })
  const profiles = sanitizeConnectionProfiles({
    work: {
      authMode: 'token',
      launcher: launcherMarkerFor(host, 'openshell'),
      mode: 'remote',
      token: { encoding: 'plain', value: 't' },
      url: 'http://127.0.0.1:33625'
    }
  })

  assert.deepEqual((profiles as Record<string, unknown>).work, {
    authMode: 'token',
    launcher: { plugin: 'openshell', ssh: STATION },
    mode: 'remote',
    token: { encoding: 'plain', value: 't' },
    url: 'http://127.0.0.1:33625'
  })
})

test('a URL or cloud gateway has no tunnel to a launcher, and says so', () => {
  const remote = launcherHost({ authMode: 'token', kind: 'remote', source: 'settings', url: 'https://box.example' })
  const cloud = launcherHost({ authMode: 'oauth', kind: 'cloud', org: 'acme', source: 'registry', url: 'https://acme.example' })

  const reasons = [remote, cloud].map(host => (host.kind === 'refused' ? host.reason : ''))

  for (const reason of reasons) {
    assert.match(reason, /remote gateway/)
    assert.match(reason, /launcher runs on the computer that serves the profile/)
  }

  assert.match(reasons[0], /https:\/\/box\.example/)
})

test("a profile a plugin already runs is served by the launcher's own computer", () => {
  const local = {
    authMode: 'token' as const,
    kind: 'remote' as const,
    launcher: { plugin: 'openshell' },
    source: 'profile' as const,
    url: 'http://127.0.0.1:33625'
  }
  const remote = {
    ...local,
    launcher: { plugin: 'openshell', ssh: STATION }
  }

  assert.deepEqual(launcherHost(local), { kind: 'local' })
  assert.deepEqual(launcherHost(remote), { kind: 'ssh', label: 'me@station', ssh: STATION })
})

test('a launcher route made over SSH is refused without that connection', () => {
  const launcher = { plugin: 'openshell', ssh: STATION }

  assert.match(String(launcherReachRefusal(launcher, null)), /runs on me@station/)
  assert.match(String(launcherReachRefusal(launcher, null)), /Connect to that host/)
})

test('a launcher route is refused on another host, accepted on the same one', () => {
  const launcher = { plugin: 'openshell', ssh: STATION }

  assert.match(String(launcherReachRefusal(launcher, { host: 'other', mode: 'ssh', user: 'me' })), /not on me@other/)

  // Same computer: host case, an unset port (22) and a re-keyed connection all
  // still reach it.
  assert.equal(launcherReachRefusal(launcher, { host: 'STATION', mode: 'ssh', port: 2222, user: 'me' }), null)
  assert.equal(launcherReachRefusal({ plugin: 'openshell', ssh: { host: 'box', mode: 'ssh' } }, { host: 'box' }), null)
})

test('a launcher on this computer needs no connection at all', () => {
  assert.equal(launcherReachRefusal({ plugin: 'openshell' }, null), null)
})
