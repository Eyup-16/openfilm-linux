import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateController } from './update-controller.mjs';
import { useUpdateChannel } from './update-channel.mjs';
import {
  LINUX_DOWNLOAD_URL,
  createManualFeedUpdater,
  linuxUpdateMode,
  parseAppUpdateUrl,
  parseFeedVersion,
} from './update-linux.mjs';

const SAMPLE_LINUX_YML = [
  'version: 0.6.0',
  'files:',
  '  - url: OpenFilm-0.6.0-x86_64.AppImage',
  '    sha512: aaa=',
  '    size: 123456',
  '    blockMapSize: 789',
  '  - url: openfilm_0.6.0_amd64.deb',
  '    sha512: bbb=',
  '    size: 234567',
  'path: OpenFilm-0.6.0-x86_64.AppImage',
  "releaseDate: '2026-12-12T00:00:00.000Z'",
].join('\n');

test('LINUX_DOWNLOAD_URL targets openfilm.dev and linuxUpdateMode detects AppImage vs .deb', () => {
  assert.equal(LINUX_DOWNLOAD_URL, 'https://openfilm.dev');
  assert.equal(linuxUpdateMode({ platform: 'linux', env: {} }), 'manual');
  assert.equal(linuxUpdateMode({ platform: 'linux', env: { APPIMAGE: '   ' } }), 'manual');
  assert.equal(linuxUpdateMode({ platform: 'linux', env: { APPIMAGE: '/tmp/OpenFilm.AppImage' } }), 'auto');
  assert.equal(linuxUpdateMode({ platform: 'darwin', env: {} }), 'auto');
  assert.equal(linuxUpdateMode({ platform: 'win32', env: {} }), 'auto');
});

test('parseAppUpdateUrl extracts HTTP/HTTPS feed URLs and rejects invalid ones', () => {
  assert.equal(
    parseAppUpdateUrl('provider: generic\nurl: https://openfilm.dev/download/desktop/linux/x64/\n'),
    'https://openfilm.dev/download/desktop/linux/x64',
  );
  assert.equal(parseAppUpdateUrl('url: "http://127.0.0.1:8080/feed"\n'), 'http://127.0.0.1:8080/feed');
  assert.equal(parseAppUpdateUrl("url: 'https://openfilm.dev/feed'\n"), 'https://openfilm.dev/feed');
  assert.equal(parseAppUpdateUrl('provider: generic\n'), null);
  assert.equal(parseAppUpdateUrl('url: file:///tmp/feed\n'), null);
  assert.equal(parseAppUpdateUrl('url: not a url\n'), null);
});

test('parseFeedVersion extracts version from linux release YAML', () => {
  assert.equal(parseFeedVersion(SAMPLE_LINUX_YML), '0.6.0');
  assert.equal(parseFeedVersion("version: '0.6.1'\n"), '0.6.1');
  assert.equal(parseFeedVersion('files:\n  - url: a.deb\n'), null);
});

test('manual feed updater checks latest/beta YAML without downloading or running prepareRestart', async () => {
  const seen = [];
  let prepareCalls = 0;
  let installCalls = 0;
  let body = SAMPLE_LINUX_YML;

  const updater = createManualFeedUpdater({
    feedUrl: 'https://openfilm.dev/download/desktop/linux/x64/',
    currentVersion: '0.5.5',
    fetch: async (url, init) => {
      seen.push({ url, cache: init?.cache });
      return { ok: true, status: 200, text: async () => body };
    },
  });

  const controller = createUpdateController({
    updater,
    version: '0.5.5',
    manual: true,
    onChange: () => {},
    prepareRestart: async () => { prepareCalls++; return { ok: true }; },
    install: async () => { installCalls++; },
  });

  const first = await controller.check();
  assert.deepEqual(seen[0], { url: 'https://openfilm.dev/download/desktop/linux/x64/latest-linux.yml', cache: 'no-store' });
  assert.equal(first.status, 'available');
  assert.equal(first.availableVersion, '0.6.0');
  assert.equal(first.manual, true);

  const opened = await controller.restart();
  assert.deepEqual(opened, { ok: true });
  assert.equal(installCalls, 1);
  assert.equal(prepareCalls, 0);
  assert.equal(controller.snapshot().status, 'available');

  useUpdateChannel(updater, 'beta');
  controller.setChannel('beta');
  const beta = await controller.check();
  assert.equal(seen[1].url, 'https://openfilm.dev/download/desktop/linux/x64/beta-linux.yml');
  assert.equal(beta.status, 'available');

  body = 'version: 0.5.5\n';
  useUpdateChannel(updater, 'stable');
  controller.setChannel('stable');
  const back = await controller.check();
  assert.equal(seen[2].url, 'https://openfilm.dev/download/desktop/linux/x64/latest-linux.yml');
  assert.equal(back.status, 'current');
  assert.equal(back.availableVersion, null);
});

test('manual feed updater maps HTTP and network errors cleanly', async () => {
  for (const status of [404, 503]) {
    const updater = createManualFeedUpdater({
      feedUrl: 'https://updates.example/linux/x64',
      currentVersion: '0.5.5',
      fetch: async () => ({ ok: false, status, text: async () => '' }),
    });
    const controller = createUpdateController({
      updater,
      version: '0.5.5',
      manual: true,
      onChange: () => {},
      prepareRestart: async () => ({ ok: true }),
      install: async () => {},
    });
    const state = await controller.check();
    assert.deepEqual([state.status, state.error], ['error', 'unavailable']);
  }

  for (const error of [
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
  ]) {
    const updater = createManualFeedUpdater({
      feedUrl: 'https://updates.example/linux/x64',
      currentVersion: '0.5.5',
      fetch: async () => { throw error; },
    });
    const controller = createUpdateController({
      updater,
      version: '0.5.5',
      manual: true,
      onChange: () => {},
      prepareRestart: async () => ({ ok: true }),
      install: async () => {},
    });
    const state = await controller.check();
    assert.deepEqual([state.status, state.error], ['error', 'offline']);
  }

  const badYaml = createManualFeedUpdater({
    feedUrl: 'https://updates.example/linux/x64',
    currentVersion: '0.5.5',
    fetch: async () => ({ ok: true, status: 200, text: async () => '<html>oops</html>' }),
  });
  const controller = createUpdateController({
    updater: badYaml,
    version: '0.5.5',
    manual: true,
    onChange: () => {},
    prepareRestart: async () => ({ ok: true }),
    install: async () => {},
  });
  const badState = await controller.check();
  assert.deepEqual([badState.status, badState.error], ['error', 'failed']);
});
