/**
 * server.json is what the Official MCP Registry serves, and every directory that ingests the registry
 * (PulseMCP, GitHub's MCP registry, mcptry) reads it. A release that bumps package.json and forgets
 * either version field here publishes a registry entry for the wrong version.
 */
import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';

const json = async (p: string) => JSON.parse(await readFile(new URL(`../${p}`, import.meta.url), 'utf-8'));

describe('server.json', () => {
  it('carries the package version in both places', async () => {
    const pkg = await json('package.json');
    const s = await json('server.json');
    expect(s.version).toBe(pkg.version);
    expect(s.packages.map((p: { version: string }) => p.version)).toEqual(s.packages.map(() => pkg.version));
  });

  it('has an https PNG icon on our own domain, which directories show next to the listing', async () => {
    const s = await json('server.json');
    expect(s.icons).toEqual([expect.objectContaining({ mimeType: 'image/png' })]);
    expect(s.icons[0].src).toMatch(/^https:\/\/www\.neurarch\.com\//);
  });
});
