/**
 * Security utilities for the headless Bedrock HTTP server:
 * - CSPRNG token generation & constant-time verification
 * - Loopback detection (refuse unauthenticated non-loopback binds by default)
 * - Host header allowlist (DNS-rebinding mitigation, wildcard suffix support for *.e2b.app)
 * - Strict CORS (never Access-Control-Allow-Origin: *)
 * - Workspace realpath jail (blocks ../ traversal, symlinks, dotfiles)
 * - Per-IP sliding-window rate limiter
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === '127.0.0.1' || h === '::1' || h === 'localhost' || h === '[::1]';
}

export function generateAuthToken() {
  return randomBytes(32).toString('hex');
}

function sha256Buf(str) {
  return createHash('sha256').update(String(str), 'utf8').digest();
}

export function verifyTokenConstantTime(provided, expected) {
  if (!expected || !provided) return false;
  const a = sha256Buf(provided);
  const b = sha256Buf(expected);
  return timingSafeEqual(a, b);
}

export function extractRequestToken(req) {
  const auth = req.headers['authorization'];
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m) return m[1].trim();
  }
  const key = req.headers['x-api-key'];
  if (typeof key === 'string' && key.trim()) {
    return key.trim();
  }
  return null;
}

/**
 * Validate Host header against allowlist patterns (e.g. "127.0.0.1", "localhost", "*.e2b.app").
 */
export function isHostAllowed(hostHeader, allowedPatterns) {
  if (!allowedPatterns || allowedPatterns.length === 0) return true;
  if (allowedPatterns.includes('*')) return true;
  if (!hostHeader || typeof hostHeader !== 'string') return false;

  // Strip port (handling IPv6 bracket notation)
  let hostname = hostHeader.trim().toLowerCase();
  if (hostname.startsWith('[')) {
    const end = hostname.indexOf(']');
    if (end === -1) return false;
    hostname = hostname.slice(0, end + 1);
  } else {
    const colon = hostname.lastIndexOf(':');
    if (colon !== -1 && hostname.indexOf(':') === colon) {
      hostname = hostname.slice(0, colon);
    }
  }

  for (const pat of allowedPatterns) {
    const p = pat.trim().toLowerCase();
    if (!p) continue;
    if (p.startsWith('*.')) {
      const suffix = p.slice(1); // ".e2b.app"
      if (hostname.endsWith(suffix) && hostname.length > suffix.length) return true;
    } else if (hostname === p) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve a user-supplied relative path safely inside workspaceRoot.
 * Blocks absolute paths, parent traversal, dotfiles, and symlink escapes.
 */
export function resolveJailedPath(workspaceRoot, relPath, opts = {}) {
  const rootReal = realpathSync(resolve(workspaceRoot));
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error('Path must be a non-empty string');
  }
  if (relPath.includes('\0')) {
    throw new Error('Path contains null byte');
  }
  if (isAbsolute(relPath)) {
    throw new Error('Absolute paths are not permitted');
  }
  const segments = relPath.replace(/\\/g, '/').split('/');
  for (const seg of segments) {
    if (seg === '..') throw new Error('Parent directory traversal is not permitted');
    if (seg.startsWith('.') && seg !== '.') throw new Error('Hidden dotfiles are not permitted');
  }

  const candidate = resolve(rootReal, relPath);
  const rel = relative(rootReal, candidate);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('Path escapes workspace root');
  }

  // If target exists, verify realpath containment (defeats symlinks pointing outside)
  if (existsSync(candidate)) {
    const realTarget = realpathSync(candidate);
    const realRel = relative(rootReal, realTarget);
    if (realRel.startsWith('..') || isAbsolute(realRel)) {
      throw new Error('Symlink escape outside workspace root is not permitted');
    }
    if (opts.mustBeFile && !statSync(realTarget).isFile()) {
      throw new Error('Target is not a regular file');
    }
    return realTarget;
  }

  // If target does not exist yet (e.g. write), verify nearest existing ancestor is inside root
  let parent = resolve(candidate, '..');
  while (!existsSync(parent) && parent !== rootReal && parent.startsWith(rootReal + sep)) {
    parent = resolve(parent, '..');
  }
  if (existsSync(parent)) {
    const parentReal = realpathSync(parent);
    const pRel = relative(rootReal, parentReal);
    if (pRel.startsWith('..') || isAbsolute(pRel)) {
      throw new Error('Parent symlink escapes workspace root');
    }
  }
  return candidate;
}

export class RateLimiter {
  constructor(maxRequests = 120, windowMs = 60_000) {
    this.maxRequests = Math.max(1, maxRequests);
    this.windowMs = Math.max(1000, windowMs);
    this.buckets = new Map();
  }

  check(ip) {
    const now = Date.now();
    let entry = this.buckets.get(ip);
    if (!entry || now - entry.start >= this.windowMs) {
      entry = { start: now, count: 0 };
      this.buckets.set(ip, entry);
      if (this.buckets.size > 10_000) {
        for (const [k, v] of this.buckets) {
          if (now - v.start >= this.windowMs) this.buckets.delete(k);
        }
      }
    }
    entry.count++;
    const remaining = Math.max(0, this.maxRequests - entry.count);
    const resetSec = Math.max(1, Math.ceil((entry.start + this.windowMs - now) / 1000));
    return {
      allowed: entry.count <= this.maxRequests,
      remaining,
      retryAfter: resetSec,
    };
  }
}

export function applySecurityHeaders(res, { isHtml = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  if (isHtml) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self' https://*.e2b.app https://arena.ai; base-uri 'none'; form-action 'none';",
    );
  } else {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none';");
  }
}

export function applyCorsHeaders(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins || allowedOrigins.length === 0) return false;
  if (allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, X-API-Key, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
    return true;
  }
  return false;
}
