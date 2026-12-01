/**
 * The Claude Code plugin (plugin/: .claude-plugin/plugin.json, hooks/hooks.json, the skill) is JSON
 * nothing else reads at test time, so a release that bumps package.json and forgets the plugin, or a
 * hook command that drifts from the one the README documents, would ship silently. `claude plugin
 * validate plugin` checks the schema; this checks that the files say what this package does, and the
 * rules Anthropic's plugin directory applies at submission (claude.com/docs/plugins/submit).
 */
import { describe, it, expect } from 'vitest';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

describe('Claude Code plugin', () => {
  it('carries the package version, so a release cannot leave the plugin behind', async () => {
    const pkg = await json('package.json');
    const plugin = await json('plugin/.claude-plugin/plugin.json');
    expect(plugin.name).toBe('neurarch');
    expect(plugin.version).toBe(pkg.version);
  });

  it('pins every npx to this exact release: the directory blocks an unpinned launcher', async () => {
    const pkg = await json('package.json');
    const pinned = `neurarch-mcp@${pkg.version}`;
    const s = (await json('plugin/.claude-plugin/plugin.json')).mcpServers.neurarch;
    expect(s.command).toBe('npx');
    expect(s.args.slice(0, 2)).toEqual(['-y', pinned]);
    expect(s.args).toContain('--hosted');
    const hooks = (await json('plugin/hooks/hooks.json')).hooks;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].matcher).toBe('Bash');
    expect(hooks.PreToolUse[0].hooks[0].command).toBe(`npx -y ${pinned} hook --hf`);
    expect(hooks.PostToolUse[0].hooks[0].command).toBe(`npx -y ${pinned} hook --edit`);
    // Every launcher the plugin declares (its JSON); the skill's prose may show a hand-made config.
    for (const f of (await walk('plugin')).filter(f => f.endsWith('.json'))) {
      for (const m of (await text(f)).matchAll(/npx -y ([\w@./-]+)/g)) {
        expect(m[1], `${f}: ${m[0]}`).toMatch(/@\d+\.\d+\.\d+$/);
      }
    }
  });

  it('runs the hook command the README documents for a hand-made config', async () => {
    const readme = await text('README.md');
    expect(readme).toContain('"command": "npx -y neurarch-mcp hook --hf"');
  });


  it('is a folder the directory accepts: README of 40+ words, the same LICENSE, small text files only', async () => {
    const files = await walk('plugin');
    const readme = (await text('plugin/README.md')).replace(/```[\s\S]*?```/g, '');
    expect(readme.split(/\s+/).filter(Boolean).length).toBeGreaterThanOrEqual(40);
    expect(await text('plugin/LICENSE')).toBe(await text('LICENSE'));
    expect(files.length).toBeLessThan(512);
    for (const f of files) {
      expect(f).toMatch(/\.(json|md)$|LICENSE$|\.claude-plugin\/icon\.png$/);
      expect((await lstat(join(root, f))).size, f).toBeLessThan(256 * 1024);
    }
  });

  it('the marketplace serves plugin/ from the stable branch, never from main', async () => {
    // plugin/ pins neurarch-mcp@<package version>. main carries a version bump before npm has it, so
    // a marketplace reading main hands new installs a version that does not exist (2026-11-30: main
    // at 0.22.3, npm at 0.22.2). stable moves to the release commit only after npm publish.
    const m = await json('.claude-plugin/marketplace.json');
    expect(m.name).toBe('neurarch-ai');
    expect(m.plugins).toEqual([expect.objectContaining({
      name: 'neurarch',
      source: { source: 'git-subdir', url: 'https://github.com/neurarch-ai/neurarch-mcp.git', path: 'plugin', ref: 'stable' },
    })]);
  });
});
