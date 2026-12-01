/**
 * plugin-hosted/ is the variant submitted to Anthropic's plugin directory. The directory takes local
 * MCP servers and command hooks only from Verified organizations, so this one carries the hosted
 * server (neurarch-mcp.fly.dev) and a skill, nothing that runs on the user's machine. These tests
 * hold it to the directory's rules (claude.com/docs/plugins/submit) and hold the skill to the tools
 * and arguments the server really has: a skill naming a tool or argument that does not exist is
 * instructions Claude cannot follow.
 */
import { describe, it, expect } from 'vitest';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_TOOLS, selectTools } from './cli.js';
import { TOOLS } from './tools.js';
import { MODEL_SOURCE_PARAM } from './server.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const text = (p: string) => readFile(join(root, p), 'utf-8');
const json = async (p: string) => JSON.parse(await text(p));

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, dir))) {
    const rel = join(dir, e);
    const st = await lstat(join(root, rel));
    if (st.isSymbolicLink()) throw new Error(`symlink in the plugin: ${rel}`);
    if (st.isDirectory()) out.push(...await walk(rel));
    else out.push(rel);
  }
  return out;
}

const HOSTED = 'https://neurarch-mcp.fly.dev/mcp';
// Fields Claude Code reads in plugin.json that this plugin uses; the directory refuses anything else
// from an unverified organization (it refused `network`).
const ALLOWED = new Set(['name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'mcpServers', 'privacyPolicyUrl']);

describe('the hosted plugin (plugin-hosted/)', () => {
  it('carries the package version and the hosted server, over https, and nothing local', async () => {
    const pkg = await json('package.json');
    const p = await json('plugin-hosted/.claude-plugin/plugin.json');
    expect(p.name).toBe('neurarch');
    expect(p.version).toBe(pkg.version);
    expect(p.license).toBe('MIT');
    for (const k of Object.keys(p)) expect(ALLOWED.has(k), `field ${k}`).toBe(true);
    expect(p.mcpServers).toEqual({ neurarch: { type: 'http', url: HOSTED } });
    const files = await walk('plugin-hosted');
    expect(files.some(f => f.includes('hooks'))).toBe(false);
  });

  it('is a folder the directory accepts', async () => {
    const files = await walk('plugin-hosted');
    const readme = (await text('plugin-hosted/README.md')).replace(/```[\s\S]*?```/g, '');
    expect(readme.split(/\s+/).filter(Boolean).length).toBeGreaterThanOrEqual(40);
    expect(await text('plugin-hosted/LICENSE')).toBe(await text('LICENSE'));
    expect(await text('plugin-hosted/.claude-plugin/icon.png')).toBe(await text('plugin/.claude-plugin/icon.png'));
    for (const f of files) {
      expect(f).toMatch(/\.(json|md)$|LICENSE$|\.claude-plugin\/icon\.png$/);
      expect((await lstat(join(root, f))).size, f).toBeLessThan(256 * 1024);
    }
  });

  it('the skill names only tools the hosted server lists, and only arguments they take', async () => {
    const skill = await text('plugin-hosted/skills/neurarch-release-gate/SKILL.md');
    expect(skill).toMatch(/^---\nname: neurarch-release-gate\ndescription: .+\n---\n/);
    const all = new Set(TOOLS.map(t => t.name));
    const listed = selectTools(false, 'core');
    // The server adds model_source to every read tool it lists (server.ts), which is how the hosted
    // server takes file text it cannot read from the user's disk.
    const params = new Set([MODEL_SOURCE_PARAM, ...listed.flatMap(t => Object.keys((t.inputSchema as { properties?: object }).properties ?? {}))]);
    // Library calls the skill quotes as code, not as tool arguments.
    const code = new Set(['from_pretrained', 'snapshot_download']);
    const named = [...skill.matchAll(/`([a-z][a-z_]+)`/g)].map(m => m[1]).filter(n => !code.has(n));
    const tools = named.filter(n => all.has(n));
    expect(tools.length).toBeGreaterThan(5);
    for (const t of tools) expect(CORE_TOOLS, t).toContain(t);
    for (const n of named.filter(n => (!all.has(n) && n.includes('_')) || ['batch', 'gpu', 'gpus', 'command', 'source', 'filename', 'config', 'tp', 'pp', 'dp', 'step', 'error'].includes(n))) {
      expect(params.has(n), `argument ${n}`).toBe(true);
    }
  });

  it('tells nobody to add a server it does not declare: the directory refuses that text', async () => {
    // Refused on 2026-11-30 ("Plugin text adds a server the plugin does not declare") for an install
    // command pointing at the local plugin. Name the other plugin; never its address or install line.
    for (const f of (await walk('plugin-hosted')).filter(f => f.endsWith('.md'))) {
      const t = await text(f);
      for (const bad of [/\/plugin (marketplace add|install)/, /claude (mcp|plugin) (add|install)/, /npx\s+(-y\s+)?neurarch/, /neurarch-ai\/neurarch-mcp(?![\w#/-]*(privacy-policy|issues))/]) {
        expect(t, `${f}: ${bad}`).not.toMatch(bad);
      }
    }
  });
});

