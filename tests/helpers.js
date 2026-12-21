import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export { http, execFileSync, spawn, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, tmpdir, join, resolve };

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
export const CLI = join(ROOT, 'bin/bedrock-bb.js');
export const BOT_GEO = JSON.parse(readFileSync(join(ROOT, 'examples/guardian_bot.geo.json'), 'utf8'));
export const BOT_ANIM = JSON.parse(readFileSync(join(ROOT, 'examples/guardian_bot.animation.json'), 'utf8'));
