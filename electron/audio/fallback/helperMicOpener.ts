// macOS microphone capture through the Swift helper's `--capture-mic` mode
// (native/apple-speech/main.swift), used in place of the native cpal capture.
//
// Why: on some macOS 26 Macs, opening an input device by ID never returns —
// cpal, Chromium's getUserMedia and ffmpeg all wait in coreaudiod's
// IOWorkLoopInit, and the cpal one froze the main process. AVAudioEngine's
// default input starts normally there, so the helper records with it and
// streams 16 kHz mono Int16 PCM over stdout. A separate process also means a
// stuck start can no longer freeze Natively: no audio within
// FIRST_AUDIO_TIMEOUT_MS fails the capture through the usual error path.
//
// The helper always records the system default input (deviceLabel is
// ignored), since that is the path that works.

import { spawn } from 'child_process';
import type { CaptureKind, CaptureSession, CaptureSessionHandlers } from './captureHost';
import type { CaptureOpener } from './rendererCaptureMonitor';

const FIRST_AUDIO_TIMEOUT_MS = 5000;

export function helperMicOpener(helperPath: string): CaptureOpener {
  return {
    open(kind: CaptureKind, _deviceLabel: string | null, handlers: CaptureSessionHandlers): Promise<CaptureSession> {
      if (kind !== 'mic') return Promise.reject(new Error('the helper captures the microphone only'));
      return new Promise((resolve, reject) => {
        const child = spawn(helperPath, ['--capture-mic'], { stdio: ['pipe', 'pipe', 'pipe'] });
        let started = false;
        let closed = false;
        let heard = false;
        let odd: Buffer | null = null;
        const session: CaptureSession = {
          id: `helper-${child.pid}`,
          label: 'Default microphone',
          nativeRate: 0,
          close() {
            closed = true;
            clearTimeout(timer);
            child.stdin.end();
            setTimeout(() => child.kill(), 1000).unref();
          },
        };
        const fail = (reason: string) => {
          if (closed) return;
          session.close();
          if (started) handlers.onEnded(reason);
          else reject(new Error(reason));
        };
        const timer = setTimeout(
          () => { if (!heard) fail(`Microphone not responding (no audio within ${FIRST_AUDIO_TIMEOUT_MS / 1000}s)`); },
          FIRST_AUDIO_TIMEOUT_MS,
        );

        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (text: string) => {
          for (const line of text.split('\n')) {
            let msg: { type?: string; message?: string; nativeRate?: number };
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg.type === 'started' && !started) {
              started = true;
              session.nativeRate = msg.nativeRate ?? 0;
              resolve(session);
            } else if (msg.type === 'error') {
              fail(msg.message ?? 'microphone helper error');
            }
          }
        });
        child.stdout.on('data', (chunk: Buffer) => {
          if (closed) return;
          heard = true;
          const bytes = odd ? Buffer.concat([odd, chunk]) : chunk;
          const even = bytes.length & ~1;
          odd = even < bytes.length ? bytes.subarray(even) : null;
          if (even === 0) return;
          // Copy into a fresh, 2-byte-aligned ArrayBuffer for the Int16 view.
          const pcm = new Int16Array(even / 2);
          Buffer.from(pcm.buffer).set(bytes.subarray(0, even));
          handlers.onData(pcm);
        });
        child.on('error', (err) => fail(`microphone helper failed to start: ${err.message}`));
        child.on('exit', (code, signal) => fail(`microphone helper exited (${signal ?? `code ${code}`})`));
      });
    },
  };
}
