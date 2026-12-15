/**
 * Linux updater mode and notify-only feed checking:
 *
 * - `.AppImage` (`APPIMAGE` set): full in-app self-update via `AppImageUpdater` reading `latest-linux.yml` or
 *   `beta-linux.yml`.
 * - `.deb` / unpacked Linux install (`APPIMAGE` unset): notify-only — fetches the channel feed to check whether a
 *   newer version exists and opens `openfilm.dev` when requested. Never downloads installers or runs `dpkg`/`pkexec`.
 *
 * Pure Node (no Electron import), so unit tests exercise it directly under `node --test`.
 */
import { EventEmitter } from 'node:events';
import { isNewer } from './update-controller.mjs';

export const LINUX_DOWNLOAD_URL = 'https://openfilm.dev';

function normalizeHttpUrl(raw) {
  const value = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return value;
  } catch {
    return null;
  }
}

/** Whether Linux updates self-install (`auto`, AppImage) or notify-only (`manual`, .deb and other installs). */
export function linuxUpdateMode({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'linux' && !String(env.APPIMAGE ?? '').trim()) return 'manual';
  return 'auto';
}

/** Extract and validate the feed URL written into `resources/app-update.yml`. */
export function parseAppUpdateUrl(yaml) {
  const match = /^url:\s*['"]?([^\r\n'"]+)['"]?\s*$/m.exec(yaml ?? '');
  return match ? normalizeHttpUrl(match[1]) : null;
}

/** Extract the target `version:` string from an electron-builder Linux feed YAML. */
export function parseFeedVersion(yaml) {
  const match = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(yaml ?? '');
  return match?.[1] ?? null;
}

/**
 * Create a lightweight EventEmitter matching the subset of `electron-updater` events and properties used by
 * `createUpdateController` and `useUpdateChannel`, checking the YAML feed without downloading any package.
 */
export function createManualFeedUpdater({
  feedUrl,
  currentVersion,
  channel = 'latest',
  fetch = globalThis.fetch,
  timeoutMs = 15_000,
}) {
  const base = normalizeHttpUrl(feedUrl);
  if (!base) throw new Error('Invalid feed URL');

  const updater = new EventEmitter();
  updater.channel = channel === 'beta' ? 'beta' : 'latest';
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.autoRunAppAfterInstall = false;

  updater.checkForUpdates = async () => {
    updater.emit('checking-for-update');
    const file = updater.channel === 'beta' ? 'beta-linux.yml' : 'latest-linux.yml';
    let response;
    try {
      response = await fetch(`${base}/${file}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const code = error?.code ?? error?.cause?.code ?? (error?.name === 'TimeoutError' ? 'ETIMEDOUT' : undefined);
      throw Object.assign(new Error(error?.message ?? 'Feed check failed'), code ? { code } : {});
    }
    if (!response.ok) {
      throw Object.assign(new Error(`Feed answered ${response.status}`), { statusCode: response.status });
    }
    const next = parseFeedVersion(await response.text());
    if (!next) throw new Error('Feed has no version');
    const info = { version: next };
    if (isNewer(next, currentVersion)) updater.emit('update-available', info);
    else updater.emit('update-not-available', info);
    return { updateInfo: info };
  };

  return updater;
}
