import { describe, expect, it } from 'vitest'

import { createLauncherConnections, type LauncherConnectionsDeps } from './launcher-connection'

// #164174: the desktop may be connected to the SSH host a plugin's launcher
// runs on. These are the host-facing answers the switch and the dials ask for.

const STATION = { host: 'station', mode: 'ssh' as const, port: 2222, user: 'me' }
const TOKEN = { encoding: 'plain', value: 't' }

const REGISTRY = { connections: [], lastUsed: 'local', launchMode: 'primary', primary: 'local', version: 2 }

function connections(config: Record<string, any>, overrides: Partial<LauncherConnectionsDeps> = {}) {
  return createLauncherConnections({
    config: () => config,
    env: () => ({}),
    hostProfiles: () => ({ profiles: [{ name: 'default' }, { name: 'sandbox' }] }),
    localProfileExists: () => false,
    pickLocalPort: async () => 41001,
    primaryProfile: () => 'default',
    registry: () => REGISTRY,
    sshTransports: () => [],
    ...overrides
  })
}

const launchedOn = (ssh?: Record<string, any>) => ({
  mode: 'ssh',
  profiles: {
    sandbox: {
      authMode: 'token',
      launcher: ssh ? { plugin: 'openshell', ssh } : { plugin: 'openshell' },
      mode: 'remote',
      token: TOKEN,
      url: 'http://127.0.0.1:33625'
    }
  },
  remote: STATION
})

describe('a launcher on the SSH host the desktop is connected to', () => {
  it('asks that host, not this computer, whether the profile exists', async () => {
    const launchers = connections({ mode: 'ssh', remote: STATION })

    expect(launchers.host()).toEqual({ kind: 'ssh', label: 'me@station', ssh: expect.objectContaining({ host: 'station' }) })
    await expect(launchers.exists('sandbox')).resolves.toBe(true)
    await expect(launchers.exists('missing')).resolves.toBe(false)
  })

  it('answers from this computer when the desktop runs the profiles itself', async () => {
    const launchers = connections({ mode: 'local' }, { localProfileExists: profile => profile === 'work' })

    expect(launchers.host()).toEqual({ kind: 'local' })
    await expect(launchers.exists('work')).resolves.toBe(true)
    await expect(launchers.exists('sandbox')).resolves.toBe(false)
  })

  it("sends a saved SSH connection's dial of the profile to the launcher on that host only", () => {
    const launchers = connections(launchedOn(STATION))

    expect(launchers.servesOver({ host: 'STATION', id: 'ssh-1', kind: 'ssh', port: 2222, user: 'me' }, 'sandbox')).toBe(true)
    // Another host, another profile, or a launcher on this computer: the
    // connection's own backend answers as before.
    expect(launchers.servesOver({ host: 'other', id: 'ssh-2', kind: 'ssh', port: 2222, user: 'me' }, 'sandbox')).toBe(false)
    expect(launchers.servesOver({ host: 'station', id: 'ssh-1', kind: 'ssh', port: 2222, user: 'me' }, 'default')).toBe(false)
    expect(launchers.servesOver({ id: 'local', kind: 'local' }, 'sandbox')).toBe(false)
    expect(connections(launchedOn()).servesOver({ ...STATION, id: 'ssh-1', kind: 'ssh' }, 'sandbox')).toBe(false)
  })

  it('dials a launcher on this computer at its own address', async () => {
    const launchers = connections(launchedOn())

    await expect(launchers.dialUrl({ plugin: 'openshell' }, 'http://127.0.0.1:33625')).resolves.toBe('http://127.0.0.1:33625')
  })

  it('reaches a launcher on the host through a forward on the live connection', async () => {
    const forwards: number[][] = []
    const ssh = { ...STATION, cancelForward: async () => undefined, forward: async (l: number, r: number) => void forwards.push([l, r]) }
    const launchers = connections(launchedOn(STATION), { sshTransports: () => [ssh] })

    await expect(launchers.dialUrl({ plugin: 'openshell', ssh: STATION }, 'http://127.0.0.1:33625')).resolves.toBe(
      'http://127.0.0.1:41001/'
    )
    expect(forwards).toEqual([[41001, 33625]])
  })

  it('refuses to dial a launcher on the host while the desktop is not connected to it', async () => {
    const launchers = connections(launchedOn(STATION))

    await expect(launchers.dialUrl({ plugin: 'openshell', ssh: STATION }, 'http://127.0.0.1:33625')).rejects.toThrow(
      /runs on me@station/
    )
  })
})
