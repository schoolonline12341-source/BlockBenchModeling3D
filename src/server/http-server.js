/**
 * Hardened headless Bedrock Model HTTP server.
 * - Safe default: 127.0.0.1:8080 (loopback)
 * - Supports 0.0.0.0:8080, refusing to run unauthenticated unless --unsafe-no-auth is explicitly set
 * - Timing-safe Bearer / X-API-Key authentication
 * - Host header allowlist (mitigates DNS rebinding; supports *.e2b.app for proxied previews)
 * - Strict CORS (deny-by-default), JSON Content-Type enforcement, body limit, rate limiter, timeouts
 */

import http from 'node:http';
import { resolve } from 'node:path';
import { handleApiRoute } from './api.js';
import { renderPreviewHTML } from './ui.js';
import {
  RateLimiter,
  applyCorsHeaders,
  applySecurityHeaders,
  extractRequestToken,
  generateAuthToken,
  isHostAllowed,
  isLoopbackHost,
  verifyTokenConstantTime,
} from './security.js';

function readJsonBody(req, maxBytes) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        const err = new Error(`Payload exceeds limit of ${maxBytes} bytes`);
        err.statusCode = 413;
        rejectBody(err);
        req.resume(); // drain remaining bytes so the HTTP 413 response completes cleanly
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (chunks.length === 0) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const err = new Error('Invalid JSON request body');
        err.statusCode = 400;
        rejectBody(err);
      }
    });
    req.on('error', (err) => {
      if (!tooLarge) rejectBody(err);
    });
  });
}

export function createBedrockServer(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const port = Number(opts.port ?? 8080);
  const workspaceRoot = resolve(opts.workspace || process.cwd());
  const maxBodyBytes = Math.max(1024, Number(opts.maxBodyBytes ?? 4 * 1024 * 1024));
  const rateLimiter = new RateLimiter(Number(opts.rateLimitPerMin ?? 120), 60_000);
  const apiOnly = Boolean(opts.apiOnly);

  let authToken = opts.authToken || process.env.BEDROCK_API_TOKEN || null;
  if (opts.generateToken && !authToken) {
    authToken = generateAuthToken();
  }

  const loopback = isLoopbackHost(host);
  if (!loopback && !authToken && !opts.unsafeNoAuth) {
    throw new Error(
      `Refusing to bind to non-loopback address '${host}:${port}' without authentication. ` +
      `Provide --auth-token <secret>, --token-file <path>, BEDROCK_API_TOKEN env var, --generate-token, ` +
      `or explicitly pass --unsafe-no-auth (dev only).`,
    );
  }

  const allowedHosts = Array.isArray(opts.allowedHosts) && opts.allowedHosts.length > 0
    ? opts.allowedHosts
    : (loopback
      ? ['127.0.0.1', 'localhost', '[::1]']
      : ['127.0.0.1', 'localhost', '[::1]', '*.e2b.app']);
  const allowedOrigins = Array.isArray(opts.allowedOrigins) ? opts.allowedOrigins : [];

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const method = (req.method || 'GET').toUpperCase();
    const pathname = reqUrl.pathname;
    const isHtml = !apiOnly && method === 'GET' && (pathname === '/' || pathname === '/index.html');

    applySecurityHeaders(res, { isHtml });
    applyCorsHeaders(req, res, allowedOrigins);

    const sendJSON = (status, data) => {
      const payload = Buffer.from(JSON.stringify(data), 'utf8');
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.length,
      });
      res.end(payload);
    };

    const sendBinary = (status, contentType, buffer) => {
      res.writeHead(status, {
        'Content-Type': contentType,
        'Content-Length': buffer.length,
      });
      res.end(buffer);
    };

    // Host header check (DNS-rebinding mitigation)
    if (!isHostAllowed(req.headers.host, allowedHosts)) {
      sendJSON(403, { error: 'Forbidden Host header' });
      return;
    }

    // Handle CORS preflight
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Rate limiting
    const ip = req.socket?.remoteAddress || 'unknown';
    const rl = rateLimiter.check(ip);
    res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfter));
      sendJSON(429, { error: 'Rate limit exceeded' });
      return;
    }

    // Serve preview UI at / (unless --api-only)
    if (isHtml) {
      const html = Buffer.from(renderPreviewHTML(), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length,
      });
      res.end(html);
      return;
    }

    // Authenticate all /api/* routes when token is configured
    if (pathname.startsWith('/api/') && authToken) {
      const provided = extractRequestToken(req);
      if (!verifyTokenConstantTime(provided, authToken)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="bedrock-bb"');
        sendJSON(401, { error: 'Unauthorized: missing or invalid Bearer token / X-API-Key' });
        return;
      }
    }

    // Enforce JSON Content-Type on mutating API requests (CSRF mitigation)
    if ((method === 'POST' || method === 'PUT' || method === 'PATCH') && pathname.startsWith('/api/')) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.includes('application/json')) {
        sendJSON(415, { error: 'Content-Type must be application/json' });
        return;
      }
    }

    try {
      const body = (method === 'POST' || method === 'PUT' || method === 'PATCH')
        ? await readJsonBody(req, maxBodyBytes)
        : {};
      await handleApiRoute({
        method,
        pathname,
        query: reqUrl.searchParams,
        body,
        workspaceRoot,
        sendJSON,
        sendBinary,
        authEnabled: Boolean(authToken),
      });
    } catch (err) {
      if (err.pluginError) {
        sendJSON(err.statusCode || 400, err.pluginError);
        return;
      }
      if (err.renderError) {
        sendJSON(err.statusCode || 400, err.renderError);
        return;
      }
      if (err.code && err.fix) {
        sendJSON(err.statusCode || 400, { error: err.code, message: err.message, fix: err.fix });
        return;
      }
      const status = err.statusCode || (
        /escape|traversal|dotfile|symlink|not permitted/i.test(err.message) ? 403
          : /ENOENT/i.test(err.code || err.message) ? 404
            : 400
      );
      sendJSON(status, { error: err.message || 'Request failed' });
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  return {
    server,
    host,
    port,
    authToken,
    unsafeNoAuth: !loopback && !authToken && Boolean(opts.unsafeNoAuth),
    listen() {
      return new Promise((res, rej) => {
        server.once('error', rej);
        server.listen(port, host, () => {
          server.removeListener('error', rej);
          const addr = server.address();
          res({ host, port: typeof addr === 'object' && addr ? addr.port : port });
        });
      });
    },
    close() {
      return new Promise((res) => server.close(() => res()));
    },
  };
}
