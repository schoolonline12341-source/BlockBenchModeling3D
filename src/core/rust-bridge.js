/**
 * Optional native accelerator bridge to `rust/bedrock-core/target/release/bedrock-core`.
 * Note: the built-in Node.js engine executes all modeling operations by default.
 */

import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_BIN = resolve(__dirname, '../../rust/bedrock-core/target/release/bedrock-core');

function isRegularFile(path) {
  try {
    return Boolean(path && existsSync(path) && statSync(path).isFile());
  } catch {
    return false;
  }
}

export function getRustBinaryPath() {
  const custom = process.env.BEDROCK_RUST_BIN;
  if (custom) return isRegularFile(custom) ? custom : null;
  if (isRegularFile(DEFAULT_BIN)) return DEFAULT_BIN;
  return null;
}

export function isRustAcceleratorAvailable() {
  return getRustBinaryPath() !== null;
}

/**
 * Invoke a subcommand of the compiled Rust accelerator with JSON stdin/stdout.
 * Returns null when the Rust binary is unavailable.
 */
export function runRustAccel(command, payload) {
  const bin = getRustBinaryPath();
  if (!bin) return null;
  const raw = execFileSync(bin, [command], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 15_000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(raw);
}

/**
 * Safe wrapper that falls back to `fallbackFn()` whenever Rust is absent, exits non-zero, or emits invalid JSON.
 */
export function runRustAccelSafe(command, payload, fallbackFn) {
  try {
    const out = runRustAccel(command, payload);
    if (out !== null) return out;
  } catch {
    // Fall through cleanly to JS implementation
  }
  return fallbackFn();
}
