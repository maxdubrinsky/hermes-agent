/**
 * profile-route-options.ts
 *
 * The connection setup `resolveProfileBackendRoute` decides a profile's
 * backend from: which remotes are active, which per-profile entries exist,
 * and which profiles a desktop plugin's launcher runs. main.ts supplies the
 * live state; the routing table itself stays in connection-config.ts.
 */

import {
  connectionScopeKey,
  profileIsLaunched,
  profileRemoteOverride,
  type ProfileRouteOptions,
  profileSshOverride
} from './connection-config'

export interface ProfileRouteOptionsDeps {
  /** The app-wide connection is a remote (URL, cloud or SSH). */
  globalRemote: () => boolean
  /** `HERMES_DESKTOP_ISOLATED_BACKEND=1`: opt out of the host singleton. */
  isolatedBackend: boolean
  /** Adds what the launched-profile host knows: whether a plugin runs the primary. */
  launched: (config: Record<string, any>, options: Omit<ProfileRouteOptions, 'primaryLaunched'>) => ProfileRouteOptions
  primaryProfile: () => string
  /** The primary profile's own backend resolves to a remote host. */
  primaryRemote: () => boolean
  readConfig: () => Record<string, any>
}

export function createProfileRouteOptions(deps: ProfileRouteOptionsDeps) {
  // Options describing the current connection setup for `resolveProfileBackendRoute`.
  return function profileRouteOptions(
    profile: string | null | undefined,
    request?: { method?: string; path?: string }
  ): ProfileRouteOptions {
    const config = deps.readConfig()
    const sshOverride = profileSshOverride(config, profile)
    const urlOverride = profileRemoteOverride(config, profile)
    const key = connectionScopeKey(profile) || deps.primaryProfile()

    return deps.launched(config, {
      // A desktop profile can be only a client-side routing alias. Keep backend
      // endpoint filters in the target's namespace (e.g. mara → default for a
      // managed SSH, gris → main-gris for a URL-remote/cloud per-profile host).
      backendProfile: sshOverride?.remoteProfile || urlOverride?.remoteProfile,
      globalRemote: deps.globalRemote(),
      primaryProfile: deps.primaryProfile(),
      profileRemoteOverride: Boolean(urlOverride || sshOverride),
      // A plugin's launcher runs THIS profile's backend (a sandbox on this
      // computer, or on the SSH host the app is connected to). Its own backend
      // answers for it wherever the window's traffic would otherwise go (#164174).
      profileLaunched: profileIsLaunched(config, profile),
      // The primary profile's own backend resolves to a remote host (its
      // per-profile override, env, or global). Unknown sub-profiles on that
      // gateway must route THROUGH it, not spawn local backends (#88296).
      primaryRemoteActive: deps.primaryRemote(),
      // A stored per-profile entry (local or remote) — pins this profile to
      // its own backend; absent entries inherit the primary's remote.
      ownEntry: Boolean((config.profiles || {})[key]),
      isolatedBackend: deps.isolatedBackend,
      requestMethod: request?.method,
      requestPath: request?.path
    })
  }
}
