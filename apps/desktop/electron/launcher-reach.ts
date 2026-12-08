/**
 * launcher-reach.ts
 *
 * Reach a plugin's launcher when it sits on the SSH host this desktop is
 * connected to (#164174).
 *
 * A launcher is a host process behind a loopback address: `127.0.0.1:33625` on
 * the computer that runs it. Over SSH that address is true THERE, so dialling
 * it here reaches nothing (ECONNREFUSED) or, worse, somebody else's service on
 * the same port of this computer. The transport that makes it true here is the
 * one the app is already authenticated on: one local→remote forward to the
 * launcher's port, and a `127.0.0.1:<localPort>` URL the descriptor can dial.
 *
 * This is the reach `preview-reach.ts` opens for a gateway's dev servers, with
 * the launcher's lifetime instead of the user's attention: a forward lasts
 * while the transport that carries it is up, and is re-opened when a reconnect
 * replaces that transport.
 */

import { loopbackTarget, rewriteToLocalPort } from './preview-reach'

/** The part of an SSH transport a forward needs. Mirrors `SshConnection`. */
export interface LauncherTransport {
  cancelForward: (localPort: number, remotePort: number) => Promise<void>
  forward: (localPort: number, remotePort: number) => Promise<void>
}

export interface LauncherReachDeps {
  /** False once the connection that authorized this lease is gone. */
  isCurrent: () => boolean
  /** Kernel-assigned free loopback port. */
  pickLocalPort: () => Promise<number>
}

interface LauncherLease {
  localPort: number
  remotePort: number
  transport: LauncherTransport
}

/**
 * Forwards to launchers, keyed by the launcher's port on the host.
 *
 * One forward per launcher port: the profile's REST calls, its JSON-RPC
 * socket and its status polls all follow the same descriptor, so a second
 * tunnel to the same port would be a second socket to the same process for no
 * reason.
 */
export class LauncherReachRegistry {
  private leases = new Map<number, LauncherLease>()

  /**
   * The URL to dial for `launcherUrl`, reached through `transport`. Failures
   * are thrown: a launcher that cannot be reached has no backend, and falling
   * back to the host-loopback address would dial this computer instead.
   */
  async resolve(
    launcherUrl: string,
    transport: LauncherTransport,
    deps: LauncherReachDeps
  ): Promise<string> {
    const target = loopbackTarget(launcherUrl)

    if (!target) {
      return launcherUrl
    }

    const existing = this.leases.get(target.port)

    if (existing && existing.transport === transport) {
      return rewriteToLocalPort(launcherUrl, existing.localPort)
    }

    if (existing) {
      // The old forward went with the transport that carried it; only the
      // record is stale.
      this.leases.delete(target.port)
    }

    const localPort = await deps.pickLocalPort()

    // The connection can die between picking a port and using it.
    if (!deps.isCurrent()) {
      throw new Error('The SSH connection to the host closed before its profile launcher could be reached.')
    }

    await transport.forward(localPort, target.port)

    this.leases.set(target.port, { localPort, remotePort: target.port, transport })

    return rewriteToLocalPort(launcherUrl, localPort)
  }

  /** The launcher's port on the host, or null when `launcherUrl` is not a loopback address. */
  portOf(launcherUrl: string): null | number {
    return loopbackTarget(launcherUrl)?.port ?? null
  }

  /** Drop the forward to one launcher: the route it belonged to is gone. */
  async close(remotePort: number): Promise<void> {
    const lease = this.leases.get(remotePort)

    if (!lease) {
      return
    }

    this.leases.delete(remotePort)
    await lease.transport.cancelForward(lease.localPort, remotePort).catch(() => undefined)
  }
}
