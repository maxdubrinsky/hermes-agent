/**
 * launcher-connection.ts
 *
 * The host-facing half of a plugin's profile launcher: which computer it sits
 * on, whether the profile exists there, and the address this desktop can dial
 * to reach it (#164174).
 *
 * `launcher-host.ts` answers the decisions; this wires them to the app's live
 * transports — the SSH connection the desktop holds, the host backend whose
 * `/api/profiles` lists what that host has, and the forward that makes the
 * launcher's loopback address true here. main.ts keeps the instance and hands
 * the plugin SDK its three answers.
 */

import { type ProfileLauncher, profileLauncherSsh } from './connection-config'
import { DESKTOP_PROFILE_NAME_RE } from './desktop-profile'
import { type DesktopRemoteRoute, resolveDesktopRemoteRoute } from './desktop-remote-route'
import { type LauncherHost, launcherHost, launcherReachRefusal, sameSshHost } from './launcher-host'
import { LauncherReachRegistry, type LauncherTransport } from './launcher-reach'

/** What the app has to say about its own connection for the decisions here. */
export interface LauncherConnectionsDeps {
  config: () => Record<string, any>
  /** The `HERMES_DESKTOP_REMOTE_URL`/`_TOKEN` pair, read at call time (default: process.env). */
  env?: () => { token?: null | string; url?: null | string }
  /** The `/api/profiles` listing of the backend that serves this desktop's profiles. */
  hostProfiles: () => Promise<unknown> | unknown
  /** A profile folder on this computer. */
  localProfileExists: (profile: string) => boolean
  /** Kernel-assigned free loopback port for a forward. */
  pickLocalPort: () => Promise<number>
  primaryProfile: () => string
  registry: () => any
  /** The SSH transports this app currently holds (one per live connection). */
  sshTransports: () => Iterable<unknown>
}

/** The addresses a `/api/profiles` listing names, lowercased. */
function listedProfileNames(listing: any): string[] {
  const rows = Array.isArray(listing?.profiles) ? listing.profiles : []
  const names = rows.map((row: any) => (typeof row === 'string' ? row : row?.name)).filter(Boolean)

  return names.map((name: string) => name.trim().toLowerCase())
}

export function createLauncherConnections(deps: LauncherConnectionsDeps) {
  const reach = new LauncherReachRegistry()

  /** The route this desktop connects through for `profile`: the window's own. */
  const routeFor = (profile: string): DesktopRemoteRoute | null =>
    resolveDesktopRemoteRoute({
      config: deps.config(),
      env: deps.env ? deps.env() : { token: process.env.HERMES_DESKTOP_REMOTE_TOKEN, url: process.env.HERMES_DESKTOP_REMOTE_URL },
      profile,
      registry: deps.registry()
    })

  /**
   * The computer that serves the profiles this desktop shows: this one, the
   * SSH host, or a URL/cloud gateway that has no tunnel to a launcher.
   */
  const hostOf = (): LauncherHost => {
    try {
      return launcherHost(routeFor(deps.primaryProfile()))
    } catch (error: any) {
      // The env pair is the dial's to validate; a plugin asking where its
      // launcher may sit gets the reason instead of an exception it cannot show.
      return { kind: 'refused', reason: String(error?.message || error) }
    }
  }

  const liveSsh = (identity: Record<string, any>): LauncherTransport | null => {
    for (const transport of deps.sshTransports()) {
      if (transport && sameSshHost(transport as Record<string, any>, identity)) {
        return transport as LauncherTransport
      }
    }

    return null
  }

  /**
   * The address to dial for a launcher route: unchanged on this computer, and
   * the local end of a forward on the connection when the launcher sits on
   * the SSH host.
   */
  const dialUrl = async (launcher: ProfileLauncher, launcherUrl: string): Promise<string> => {
    if (!launcher.ssh) {
      return launcherUrl
    }

    const ssh = liveSsh(launcher.ssh)
    const refusal = launcherReachRefusal(launcher, ssh)

    if (refusal) {
      throw new Error(refusal)
    }

    return reach.resolve(launcherUrl, ssh as LauncherTransport, {
      isCurrent: () => liveSsh(launcher.ssh!) === ssh,
      pickLocalPort: deps.pickLocalPort
    })
  }

  return {
    dialUrl,

    host: hostOf,

    /** Whether `profile` exists on the computer that serves it. */
    async exists(profile: string): Promise<boolean> {
      if (profile !== 'default' && !DESKTOP_PROFILE_NAME_RE.test(profile)) {
        return false
      }

      if (hostOf().kind !== 'ssh') {
        return profile === 'default' || deps.localProfileExists(profile)
      }

      // This computer's folders say nothing about that host; its own gateway
      // lists every profile on disk there.
      return listedProfileNames(await deps.hostProfiles()).includes(profile.toLowerCase())
    },

    /**
     * True when `profile` runs behind a launcher on the host that `source`, a
     * saved connection, reaches over SSH. A dial scoped to that connection
     * then takes the launcher's route: the host's shared backend refuses a
     * profile a plugin runs elsewhere.
     */
    servesOver(source: null | Record<string, any> | undefined, profile: string): boolean {
      const launcherSsh = source?.kind === 'ssh' ? profileLauncherSsh(deps.config(), profile) : null

      return Boolean(launcherSsh && sameSshHost(source as Record<string, any>, launcherSsh))
    },

    /** The address to dial for a remote route: its own, or a launcher's (see dialUrl). */
    async dialUrlFor(route: { launcher?: ProfileLauncher; url: string }): Promise<string> {
      return route.launcher ? dialUrl(route.launcher, route.url) : route.url
    },

    /** Forget the forward to a launcher route that no longer serves anything. */
    async drop(launcherUrl: string): Promise<void> {
      const port = reach.portOf(launcherUrl)

      if (port) {
        await reach.close(port)
      }
    }
  }
}
