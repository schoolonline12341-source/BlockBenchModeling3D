/**
 * Optional external Blender beauty renderer bridge (zero npm dependencies).
 * Same detection pattern as rust-bridge.js: BEDROCK_BLENDER_BIN env var, else `blender` on PATH.
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportGLTF } from './codecs/exporters.js';
import { CAMERA_PRESETS } from './renderer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const BLENDER_SCRIPT_PATH = resolve(__dirname, '../../scripts/blender_render.py');

let cachedProbe = null;
let cachedEnvBin = undefined;

function createStructuredError(payload, statusCode = 400) {
  const err = new Error(`${payload.error}: ${payload.fix}`);
  err.renderError = payload;
  err.code = payload.error;
  err.statusCode = statusCode;
  return err;
}

/**
 * Probe Blender binary once per process (re-probes if BEDROCK_BLENDER_BIN changes, e.g. in tests).
 */
export function detectBlender({ force = false } = {}) {
  const envBin = process.env.BEDROCK_BLENDER_BIN || '';
  if (!force && cachedProbe && cachedEnvBin === envBin) return cachedProbe;
  cachedEnvBin = envBin;

  const candidates = envBin ? [envBin] : ['blender'];
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const firstLine = String(out || '').trim().split(/\r?\n/)[0] || '';
      const m = firstLine.match(/Blender\s+([^\s]+)/i);
      cachedProbe = {
        blender_available: true,
        blender_path: bin,
        blender_version: m ? m[1] : (firstLine || 'unknown'),
      };
      return cachedProbe;
    } catch {
      // Try next candidate
    }
  }
  cachedProbe = {
    blender_available: false,
    blender_path: null,
    blender_version: null,
  };
  return cachedProbe;
}

function boundedTail(text, maxLines = 20, maxChars = 1500) {
  const lines = String(text || '').trim().split(/\r?\n/);
  const tail = lines.slice(-maxLines).join('\n');
  return tail.length > maxChars ? tail.slice(-maxChars) : tail;
}

function killProcessGroup(child) {
  if (!child?.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch {}
  }
}

/**
 * Render a Bedrock project using Blender (`scripts/blender_render.py`).
 * Always throws structured errors on missing binary, failed render, or timeout.
 */
export async function renderProjectWithBlender(project, opts = {}) {
  const probe = detectBlender();
  if (!probe.blender_available || !probe.blender_path) {
    throw createStructuredError({
      error: 'blender_not_found',
      fix: 'Install Blender >= 4.0 or set BEDROCK_BLENDER_BIN, or re-run with --render-engine software.',
    }, 400);
  }

  const width = Math.max(32, Math.min(2048, Math.floor(Number(opts.width ?? 512))));
  const height = Math.max(32, Math.min(2048, Math.floor(Number(opts.height ?? 512))));
  const view = opts.view || 'iso';
  const preset = CAMERA_PRESETS[view] || CAMERA_PRESETS.iso;
  const yaw = opts.yaw !== undefined ? Number(opts.yaw) : preset.yaw;
  const pitch = opts.pitch !== undefined ? Number(opts.pitch) : preset.pitch;
  const samples = Math.max(1, Math.min(512, Math.floor(Number(opts.samples ?? opts.blender_samples ?? 32))));
  const transparent = Boolean(opts.transparent);
  const worldHex = String(opts.world || '#1c212a');
  const timeoutMs = Math.max(1000, Math.min(600_000, Math.floor(Number(opts.timeoutMs ?? opts.blender_timeout ?? 180_000))));

  const workDir = mkdtempSync(join(opts.tempRoot || tmpdir(), 'bb-blender-'));
  const modelFile = join(workDir, 'model.gltf');
  const outPng = join(workDir, 'render.png');
  const t0 = performance.now();

  try {
    const texPng = opts.texturePng || null;
    const gltf = exportGLTF(project, { pose: opts.pose || null, texturePng: texPng });
    writeFileSync(modelFile, JSON.stringify(gltf, null, 2));

    const args = [
      '--background',
      '--factory-startup',
      '--python', BLENDER_SCRIPT_PATH,
      '--',
      '--input', modelFile,
      '--output', outPng,
      '--yaw', String(yaw),
      '--pitch', String(pitch),
      '--camera', String(view),
      '--samples', String(samples),
      '--width', String(width),
      '--height', String(height),
      '--transparent', transparent ? '1' : '0',
      '--world', worldHex,
    ];

    const execResult = await new Promise((res, rej) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const child = spawn(probe.blender_path, args, {
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child);
      }, timeoutMs);
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('error', (err) => {
        clearTimeout(timer);
        rej(createStructuredError({
          error: 'blender_failed',
          fix: boundedTail(err.message || String(err)) || 'Failed to spawn Blender process.',
        }, 500));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) {
          rej(createStructuredError({
            error: 'blender_timeout',
            fix: `Blender exceeded ${timeoutMs}ms timeout. Re-run with a larger --blender-timeout or use --render-engine software.`,
          }, 504));
          return;
        }
        res({ code, stdout, stderr });
      });
    });

    if (execResult.code !== 0 || !existsSync(outPng)) {
      const tail = boundedTail(execResult.stderr || execResult.stdout || `Exit code ${execResult.code}`);
      throw createStructuredError({
        error: 'blender_failed',
        fix: `${tail || 'Blender exited without writing output PNG.'} (Fallback: --render-engine software.)`,
      }, 500);
    }

    const png = readFileSync(outPng);
    if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
      throw createStructuredError({
        error: 'blender_failed',
        fix: 'Blender output file is not a valid PNG image. Re-run with --render-engine software.',
      }, 500);
    }

    return {
      render_engine: 'blender',
      engine: 'blender',
      blender_version: probe.blender_version,
      blender_path: probe.blender_path,
      width,
      height,
      view,
      yaw,
      pitch,
      samples,
      transparent,
      duration_ms: Math.round((performance.now() - t0) * 100) / 100,
      png,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
