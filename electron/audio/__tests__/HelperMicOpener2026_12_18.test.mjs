// helperMicOpener (electron/audio/fallback/helperMicOpener.ts) against a fake
// helper: the "started" handshake, a sample split across two stdout chunks,
// and an unexpected exit reported through onEnded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { helperMicOpener } = require(path.join(repoRoot, 'dist-electron/electron/audio/fallback/helperMicOpener.js'));

test('streams PCM split across chunks, then reports the helper exiting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-mic-'));
  const fake = path.join(dir, 'fake-helper');
  // Samples 1, -2, 3 (little-endian Int16) written as 3 bytes + 3 bytes, then exit 7.
  fs.writeFileSync(fake, [
    '#!/bin/sh',
    `echo '{"type":"started","nativeRate":48000,"channels":1}' >&2`,
    "printf '\\001\\000\\376'",
    'sleep 0.2',
    "printf '\\377\\003\\000'",
    'sleep 0.2',
    'exit 7',
  ].join('\n'), { mode: 0o755 });

  const samples = [];
  let ended;
  const endedP = new Promise((resolve) => { ended = resolve; });
  const session = await helperMicOpener(fake).open('mic', null, {
    onData: (pcm) => samples.push(...pcm),
    onEnded: (reason) => ended(reason),
  });
  assert.equal(session.nativeRate, 48000);
  assert.match(await endedP, /exited \(code 7\)/);
  assert.deepEqual(samples, [1, -2, 3]);
});

test('refuses system audio', async () => {
  await assert.rejects(helperMicOpener('/nonexistent').open('system', null, { onData() {}, onEnded() {} }));
});
