import assert from 'node:assert/strict'

import { test } from 'vitest'

import { LauncherReachRegistry, type LauncherTransport } from './launcher-reach'

// #164174: a launcher behind `127.0.0.1:33625` on an SSH host is reached
// through the connection the app already holds, exactly once per launcher
// port, and the descriptor dials this computer's end of that forward.

const LAUNCHER = 'http://127.0.0.1:33625'

function transport(name = 'ssh-1') {
  const calls = { cancel: [] as number[][], forward: [] as number[][] }

  const value = {
    cancelForward: async (localPort: number, remotePort: number) => {
      calls.cancel.push([localPort, remotePort])
    },
    forward: async (localPort: number, remotePort: number) => {
      calls.forward.push([localPort, remotePort])
    },
    name
  }

  return { calls, value }
}

function deps(ports: number[] = [41001, 41002]) {
  let current = true
  const queue = [...ports]

  return {
    fail: () => {
      current = false
    },
    value: {
      isCurrent: () => current,
      pickLocalPort: async () => queue.shift()!
    }
  }
}

test('a loopback launcher is dialled through one forward, and the URL follows it', async () => {
  const reach = new LauncherReachRegistry()
  const ssh = transport()
  const pick = deps()

  const url = await reach.resolve(LAUNCHER, ssh.value, pick.value)

  assert.deepEqual(ssh.calls.forward, [[41001, 33625]])
  assert.equal(url, 'http://127.0.0.1:41001/')
  assert.equal(reach.portOf(LAUNCHER), 33625)
})

test('the REST calls and the socket of one profile share one forward', async () => {
  const reach = new LauncherReachRegistry()
  const ssh = transport()
  const pick = deps()

  const first = await reach.resolve(LAUNCHER, ssh.value, pick.value)
  const second = await reach.resolve(`${LAUNCHER}/api/status`, ssh.value, pick.value)

  assert.equal(first, second.replace('/api/status', '/'))
  assert.deepEqual(ssh.calls.forward, [[41001, 33625]])
})

test('a reconnect replaces the forward instead of dialling the dead one', async () => {
  const reach = new LauncherReachRegistry()
  const before = transport('ssh-1')
  const after = transport('ssh-2')
  const pick = deps()

  await reach.resolve(LAUNCHER, before.value, pick.value)

  const url = await reach.resolve(LAUNCHER, after.value, pick.value)

  assert.deepEqual(after.calls.forward, [[41002, 33625]])
  assert.equal(url, 'http://127.0.0.1:41002/')
})

test('a connection that dies mid-forward fails the dial instead of dialling this computer', async () => {
  const reach = new LauncherReachRegistry()
  const ssh = transport()
  const pick = deps()

  pick.fail()

  await assert.rejects(() => reach.resolve(LAUNCHER, ssh.value, pick.value), /closed before its profile launcher/)
  assert.deepEqual(ssh.calls.forward, [])
})

test('a forward is dropped when the route it belonged to is gone', async () => {
  const reach = new LauncherReachRegistry()
  const ssh = transport()
  const pick = deps()

  await reach.resolve(LAUNCHER, ssh.value, pick.value)
  await reach.close(33625)

  assert.deepEqual(ssh.calls.cancel, [[41001, 33625]])
  // Closing twice touches nothing: a switch off and a teardown may both run.
  await reach.close(33625)
  assert.deepEqual(ssh.calls.cancel, [[41001, 33625]])
})

test('an address that is not loopback is left alone', async () => {
  const reach = new LauncherReachRegistry()

  assert.equal(await reach.resolve('https://box.example:8443', transport().value, deps().value), 'https://box.example:8443')
})

test('a failed forward is not remembered', async () => {
  const reach = new LauncherReachRegistry()
  const broken: LauncherTransport = {
    cancelForward: async () => undefined,
    forward: async () => {
      throw new Error('forward refused')
    }
  }

  await assert.rejects(() => reach.resolve(LAUNCHER, broken, deps().value), /forward refused/)
  assert.equal(reach.portOf(LAUNCHER), 33625)
})
