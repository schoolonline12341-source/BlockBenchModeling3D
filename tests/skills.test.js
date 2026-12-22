import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { buildMobPack, createMobProject } from '../src/core/mob-project.js';

const CANON_DIR = resolve('skills/bedrock-bb');
const LINK_PATHS = ['.agents/skills/bedrock-bb', '.claude/skills/bedrock-bb'];
const ALLOWED_FM_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata']);
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function listFilesRecursive(root, base = root) {
  const out = [];
  for (const ent of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(root, ent.name);
    if (ent.isDirectory()) out.push(...listFilesRecursive(full, base));
    else out.push(full.slice(base.length + 1).replace(/\\/g, '/'));
  }
  return out;
}

function parseFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(m, 'SKILL.md must start with YAML frontmatter between --- markers');
  const fields = {};
  for (const rawLine of m[1].split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const kv = rawLine.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    assert.ok(kv, `Invalid frontmatter line: ${rawLine}`);
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    fields[kv[1]] = val;
  }
  return { fields, body: m[2] };
}

test('skills: canonical layout and .agents/.claude exposures resolve to identical content', () => {
  assert.ok(existsSync(join(CANON_DIR, 'SKILL.md')), 'canonical SKILL.md missing');
  const canonFiles = listFilesRecursive(CANON_DIR);
  assert.ok(canonFiles.includes('SKILL.md'));
  assert.ok(canonFiles.includes('references/workflows.md'));
  assert.ok(canonFiles.includes('references/traps.md'));
  assert.ok(canonFiles.includes('references/renderer.md'));
  assert.ok(canonFiles.includes('references/plugins.md'));
  assert.ok(canonFiles.includes('assets/mob-config.example.json'));
  assert.ok(canonFiles.includes('assets/boss-config.example.json'));

  const canonSkillBytes = readFileSync(join(CANON_DIR, 'SKILL.md'));
  for (const lp of LINK_PATHS) {
    const lst = lstatSync(lp);
    if (lst.isSymbolicLink()) {
      assert.equal(readlinkSync(lp), '../../skills/bedrock-bb', `${lp} symlink must be relative '../../skills/bedrock-bb'`);
    } else if (lst.isFile()) {
      // Windows checkout without symlink support can materialize committed symlink as text file holding target path
      const txt = readFileSync(lp, 'utf8').trim();
      assert.equal(txt, '../../skills/bedrock-bb', `${lp} file must be a symlink target text or real copy directory`);
      const target = resolve(dirname(lp), txt);
      assert.ok(existsSync(join(target, 'SKILL.md')), `${lp} target does not resolve to SKILL.md`);
      continue;
    } else {
      assert.ok(statSync(lp).isDirectory(), `${lp} must be symlink or directory copy`);
    }
    const targetFiles = listFilesRecursive(lp);
    assert.deepEqual(targetFiles, canonFiles, `${lp} file list disagrees with canonical skills/bedrock-bb`);
    assert.deepEqual(readFileSync(join(lp, 'SKILL.md')), canonSkillBytes, `${lp}/SKILL.md disagrees with canonical`);
    for (const rel of canonFiles) {
      assert.deepEqual(readFileSync(join(lp, rel)), readFileSync(join(CANON_DIR, rel)), `${lp}/${rel} disagrees with canonical`);
    }
  }
});

test('skills: SKILL.md frontmatter is spec-compliant, body fits budget, and one-level references exist', () => {
  const md = readFileSync(join(CANON_DIR, 'SKILL.md'), 'utf8');
  const { fields, body } = parseFrontmatter(md);

  for (const k of Object.keys(fields)) {
    assert.ok(ALLOWED_FM_KEYS.has(k), `Disallowed client-specific frontmatter field '${k}'`);
  }
  assert.equal(fields.name, 'bedrock-bb', 'frontmatter name must match directory name');
  assert.ok(fields.name.length >= 1 && fields.name.length <= 64);
  assert.match(fields.name, NAME_RE);
  assert.ok(!fields.name.includes('--'), 'name must not contain consecutive hyphens');

  assert.ok(fields.description && fields.description.length >= 1 && fields.description.length <= 1024, `description length ${fields.description?.length} out of range`);
  assert.match(fields.description, /use when/i, 'description must state when to use the skill');
  assert.match(fields.description, /not Java/i, 'description should carry negative scope');
  assert.equal(fields.license, 'MIT');
  assert.ok(fields.compatibility && fields.compatibility.length <= 500);

  const bodyLines = body.split(/\r?\n/).length;
  assert.ok(bodyLines < 500, `SKILL.md body must be < 500 lines (got ${bodyLines})`);
  assert.ok(body.length < 20_000, `SKILL.md body unexpectedly large (${body.length} chars)`);

  // Every referenced references/... or assets/... path exists one level deep
  const refs = new Set([...body.matchAll(/`((?:references|assets)\/[A-Za-z0-9._-]+)`/g)].map((m) => m[1]));
  assert.ok(refs.size >= 6, 'SKILL.md should reference all 4 references/ and 2 assets/ files');
  for (const rel of refs) {
    assert.ok(existsSync(join(CANON_DIR, rel)), `Referenced path missing: ${rel}`);
  }
});

test('skills: no stale schema/tool-list duplication and load-bearing rules are present', () => {
  const md = readFileSync(join(CANON_DIR, 'SKILL.md'), 'utf8');
  assert.ok(!md.includes('"inputSchema"'), 'SKILL.md must not dump MCP JSON schemas');
  const toolMentions = new Set(md.match(/\bbedrock_[a-z_]+\b/g) || []);
  assert.ok(toolMentions.size <= 3, `SKILL.md must not enumerate MCP tool list (found ${toolMentions.size})`);

  assert.match(md, /capabilities/i, 'must instruct discovering capabilities first');
  assert.match(md, /render.*inspect|visually inspect/i, 'must enforce render-and-look');
  assert.match(md, /request-only|placeholder_sounds/i, 'must enforce request-only sounds/particles');
  assert.match(md, /opt-in/i, 'must enforce opt-in plugins');
  assert.match(md, /--unsafe-no-auth/, 'must warn against --unsafe-no-auth on non-loopback binds');
  assert.match(md, /not.*live Minecraft|live Minecraft Bedrock client/i, 'must note in-game unverified distinction');
});

test('skills: bundled mob-config and boss-config examples build clean with zero placeholder assets', () => {
  const mobCfg = JSON.parse(readFileSync(join(CANON_DIR, 'assets/mob-config.example.json'), 'utf8'));
  const bossCfg = JSON.parse(readFileSync(join(CANON_DIR, 'assets/boss-config.example.json'), 'utf8'));

  assert.equal(bossCfg.archetype, 'boss');
  assert.equal(bossCfg.behavior?.movement, 'fly');
  assert.equal(mobCfg.behavior?.movement, 'walk');

  for (const [label, cfg] of [['mob-config', mobCfg], ['boss-config', bossCfg]]) {
    const mob = createMobProject(cfg);
    const built = buildMobPack(mob, { runtimeOnly: true });
    assert.equal(built.validation.valid, true, `${label} failed validation: ${JSON.stringify(built.validation.issues)}`);
    assert.deepEqual(built.placeholder_assets, [], `${label} must emit zero placeholder assets`);
    assert.ok(!Object.keys(built.artifacts).some((k) => k.endsWith('.wav') || k.endsWith('.ogg') || k.startsWith('particles/')), `${label} unexpectedly emitted audio/particles`);
  }

  // Also test install-skill.sh idempotency & overwrite refusal in a temp HOME
  const tmpHome = mkdtempSync(join(tmpdir(), 'bb-skill-inst-'));
  try {
    const env = { ...process.env, HOME: tmpHome };
    const first = spawnSync('sh', ['skills/install-skill.sh', '--claude'], { encoding: 'utf8', env });
    assert.equal(first.status, 0, first.stderr);
    assert.ok(existsSync(join(tmpHome, '.claude/skills/bedrock-bb/SKILL.md')));
    assert.ok(!existsSync(join(tmpHome, '.agents/skills/bedrock-bb/SKILL.md')));

    const second = spawnSync('sh', ['skills/install-skill.sh', '--claude'], { encoding: 'utf8', env });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Already up to date/);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
