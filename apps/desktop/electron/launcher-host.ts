/**
 * launcher-host.ts
 *
 * Where a desktop plugin's launcher may sit, and how a stored launcher route
 * is tied to that computer.
 *
 * `host.setProfileBackend` lets a plugin run a profile's backend behind its own
 * loopback launcher. The launcher is a process on ONE computer, and the
 * profile it serves is a profile of that computer's Hermes. This app may be
 * connected to that computer over SSH, in which case the launcher's loopback
 * address is true there and meaningless here (#164174). So the route has to
 * record which computer it was made on, and only be dialled over the
 * connection that reaches it:
 *
 *   - this computer      — the address is already true; nothing to record.
 *   - an SSH host        — the launcher's address is reached through a forward
 *                          on that connection, and the entry keeps the host it
 *                          was made on so a same-named profile of another
 *                          computer is never sent to it.
 *   - a URL/cloud remote — there is no tunnel to a launcher, so the switch is
 *                          refused with that reason instead of being made and
 *                          failing later.
 *
 * Pure: no electron, no I/O. main.ts supplies the route and the IPC handler
 * supplies the answer.
 */

import { launcherSshHost, type ProfileLauncher } from './connection-config'
import type { DesktopRemoteRoute } from './desktop-remote-route'

type SshConfig = Record<string, any>

export type LauncherHost =
  | { kind: 'local' }
  | { kind: 'ssh'; label: string; ssh: SshConfig }
  | { kind: 'refused'; reason: string }

/** The host label a dialog and an error name: `me@station`. */
export function launcherHostLabel(ssh: SshConfig): string {
  const host = String(ssh.host || '')

  return ssh.user ? `${ssh.user}@${host}` : host
}

/**
 * Where the profiles this desktop shows are served, from the route the app
 * connects through (null means this computer).
 */
export function launcherHost(route: DesktopRemoteRoute | null): LauncherHost {
  if (!route) {
    return { kind: 'local' }
  }

  if (route.kind === 'ssh') {
    return { kind: 'ssh', label: launcherHostLabel(route.ssh), ssh: route.ssh }
  }

  // A profile a plugin already runs: the launcher's own computer is the one
  // that serves it, and a launcher without an SSH connection runs here.
  if (route.launcher) {
    return route.launcher.ssh
      ? { kind: 'ssh', label: launcherHostLabel(route.launcher.ssh), ssh: route.launcher.ssh }
      : { kind: 'local' }
  }

  const url = 'url' in route ? String(route.url || '') : ''

  return {
    kind: 'refused',
    reason:
      `This desktop is connected to a remote gateway${url ? ` at ${url}` : ''}, which serves the profiles. ` +
      "A plugin's launcher runs on the computer that serves the profile, and this app can only reach one over SSH."
  }
}

/**
 * The launcher marker to store: `{ plugin }` on this computer, and
 * `{ plugin, ssh }` when the launcher sits on the SSH host the app is
 * connected to.
 */
export function launcherMarkerFor(host: LauncherHost, plugin: string): ProfileLauncher {
  const ssh = host.kind === 'ssh' ? launcherSshHost(host.ssh) : null

  return ssh ? { plugin, ssh } : { plugin }
}

/**
 * The same computer: same host, login and port, compared the way the
 * connection registry tells two SSH entries apart. A re-keyed connection still
 * reaches it.
 */
export function sameSshHost(a: SshConfig, b: SshConfig): boolean {
  return (
    String(a.host || '').toLowerCase() === String(b.host || '').toLowerCase() &&
    String(a.user || '').toLowerCase() === String(b.user || '').toLowerCase() &&
    Number(a.port || 22) === Number(b.port || 22)
  )
}

/**
 * Why a stored launcher route cannot be dialled right now, or null when it can.
 *
 * A launcher entry made over SSH names the host it was made on. Dialling its
 * loopback address without that connection would reach whatever listens on
 * that port of THIS computer — another profile's backend at best, somebody
 * else's service at worst.
 */
export function launcherReachRefusal(
  launcher: ProfileLauncher,
  connected: SshConfig | null
): null | string {
  if (!launcher.ssh) {
    return null
  }

  if (!connected) {
    return (
      `Profile backend is a launcher that ${launcher.plugin} runs on ${launcherHostLabel(launcher.ssh)}. ` +
      'Connect to that host over SSH to use it.'
    )
  }

  if (!sameSshHost(launcher.ssh, connected)) {
    return (
      `Profile backend is a launcher that ${launcher.plugin} runs on ${launcherHostLabel(launcher.ssh)}, ` +
      `not on ${launcherHostLabel(connected)}.`
    )
  }

  return null
}
