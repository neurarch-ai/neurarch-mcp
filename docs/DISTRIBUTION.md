# Where this server is listed, and how each listing is kept current

Every registry wants the same metadata; it is prepared once here. Order
matters: the official registry first, because the directories crawl it.

| Where | Mechanism | Status, probed 2026-11-30 | On each release |
|---|---|---|---|
| npm | `npm publish` of the tarball packed from the release commit | **0.22.2 live** (shasum b4414361). Downloads count tarball fetches, not people: most of each 30-day total falls on release days, when mirrors fetch the new version | version bump PR, merge, pack, `npm publish` (Xin, needs her OTP) |
| GitHub Release | `gh release create v<version>` on the release commit, both `.mcpb` attached | v0.22.2 (until 2026-11-30 the latest was v0.15.1, so the README's Claude Desktop button handed out a September build) | tag the commit npm was packed from (not `main` after it), attach both `.mcpb` |
| Hosted (`neurarch-mcp.fly.dev`) | `fly deploy -a neurarch-mcp --remote-only` from the release commit | 0.22.2; `/health` and `initialize` report the version. Does not follow npm on its own | deploy, then read `serverInfo.version` |
| Official MCP Registry | `server.json` + `mcp-publisher publish` (GitHub device login for `io.github.neurarch-ai/*`; the token expires) | **serving 0.21.0** (2026-10-20). PulseMCP, GitHub's MCP registry and most directories ingest from here, so they show that version's description | after `npm publish` (the registry checks the package exists): `mcp-publisher login github`, `mcp-publisher publish` |
| Anthropic plugin directory | `plugin-hosted/` submitted at claude.ai/directory/manage, tracking the `stable` branch | validated 2026-11-30, submission waiting on the Compliance step (Xin). Unverified organizations may not ship command hooks or local MCP servers, which is why `plugin/` (hooks, npx server) is not the one submitted | after `npm publish`: `git push origin <release commit>:stable`. `plugin/` pins `neurarch-mcp@<version>`, so `stable` must never point at a version npm does not have |
| Claude Code marketplace (ours) | `.claude-plugin/marketplace.json` -> `git-subdir` of this repo, path `plugin`, ref `stable` | live: `/plugin marketplace add neurarch-ai/neurarch-mcp`. Until 2026-11-30 it read `./plugin` from main, so a version bump on main pinned new installs to a version npm did not have yet | after `npm publish`: `git push origin <release commit>:stable` (the same step the plugin directory needs). A plugin-hosted docs fix that must ship before the next npm release is cherry-picked onto `stable` |
| Smithery | none | closed: Smithery shut down accounts, API keys, the CLI and its proxy on 2026-10-31 (now part of Arcade). smithery.ai stays a public directory of a curated set of verified servers, with no self-publishing; our page 404s. The README badge was removed 2026-11-30. `npm run build:mcpb` still emits a `.smithery.mcpb` that nothing reads | nothing |
| Glama | `glama.json`; builds from the repo with the Dockerfile settings in its admin | listed and claimed; tool definitions rated A (TDQS 3.7/5, 19 tools, v0.22.3 build), maintenance B | nothing; Glama builds new commits |
| awesome-mcp-servers | [PR #16599](https://github.com/punkpeye/awesome-mcp-servers/pull/16599) | open; its last blocker (a Glama quality score) is now met, maintainer told 2026-11-30 | re-check the thread within a week and before day 30 |
| Cursor directory | cursor.directory/plugins/neurarch-mcp, submitted 2026-09-01 | unknown: the page answered 429 when probed | nothing |
| PulseMCP | ingests the Official MCP Registry | not listed (submissions paused) | nothing |
| Claude Desktop directory (`.mcpb`) | none: Anthropic no longer accepts MCPB listings; local servers go through plugins | closed channel | nothing |
| Docker MCP Catalog | [PR #4867](https://github.com/docker/mcp-registry/pull/4867) | open since 2026-09-01 with no reply; no community PR merged since. Treat as dead | nothing |
| mcp.so | paid listing ($39) | skipped | nothing |
| VS Code | the `vscode.dev/redirect/mcp/install` badge in the README | live | nothing |

## PyPI

`neurarch-trace` 0.1.0 is live. Releases go through Trusted Publishing: bump `version` in `python/neurarch-trace/pyproject.toml`, tag `trace-v<version>`, push the tag; `.github/workflows/publish-pypi.yml` tests, builds and publishes with no token in the repo.

## awesome-mcp-servers entry

Under **Data Science Tools** (alphabetical):

```
- [neurarch-ai/neurarch-mcp](https://github.com/neurarch-ai/neurarch-mcp) 📇 🏠 🍎 🪟 🐧 - Structural awareness of a PyTorch model for the agent: layers, params, FLOPs, blast radius, the design linter, the full readiness/cost/deployment verdict, and which of k candidate designs to train. Offline, no key.
```

## Docker MCP Catalog `server.yaml`

```yaml
name: neurarch-mcp
image: mcp/neurarch
type: server
meta:
  category: data-science
  tags:
    - pytorch
    - machine-learning
    - lint
    - neural-network
about:
  title: Neurarch
  description: Structural awareness of a PyTorch model for the agent: layers, params, FLOPs, blast radius, the design linter, the full readiness/cost/deployment verdict, and which of k candidate designs to train. Reads a .py, a .neurarch.json, a bundled reference architecture (zoo:<id>) or a Hugging Face repo (hf:<org/name>, opt-in network).
  icon: https://neurarch.com/favicon.png
source:
  project: https://github.com/neurarch-ai/neurarch-mcp
  branch: main
  dockerfile: Dockerfile
config:
  description: The server runs hosted-style inside the container; pass model_path (zoo:/hf:) or model_source (inline text) on each call, or mount a directory and pass a path.
  secrets:
    - name: neurarch.hf_token
      env: HF_TOKEN
      example: hf_xxx
```

The catalog builds from `Dockerfile` in this repo, which starts the server in
hosted mode with `--hf`; a mounted model directory works through `model_path`.

## Smithery follow-ups (historical: Smithery closed self-publishing on 2026-10-31)

Score 47/100 as of 2026-09-01, unverified. Verification wants: a homepage (set to
https://www.neurarch.com/mcp), a TXT record on that host (DNS, not done), the
Smithery badge in the README (done), and a paid plan (no). The quality score
comes from the published release; a bundle whose manifest lists all 28 read tools
with descriptions, not the 8 headline ones, is the cheap next step.

## Launch checklist (once per major release)

1. `npm publish`, then `mcp-publisher publish`.
2. GitHub release with the `.mcpb` attached and the CHANGELOG section as the body.
3. Claim / resubmit the directories above.
4. Post: the real-repos study (`docs/REAL_REPOS_STUDY.md`) is the hook, the GIF is the visual, the tiny-vit.py planted bug is the reproducible demo.
5. Every outbound link carries `?utm_source=<channel>`, so the channel that actually brings people is measurable. **This server tags its two links as of 2026-09-09** (`SOURCE_TAG` in `src/lib/neurarchApi.ts`, pinned by a test in `src/ledgerTools.test.ts`); the sentence had been here since the first release with nothing honouring it, and the neurarch repo's `/api/metrics/visit` had nowhere to store the value until migration 042.

   Only the two links that already existed are tagged. Tool output is an agent's context window, and adding a link to a finding so a click can be counted would be spending someone else's tokens on our analytics. A test asserts `checkDesign.ts` contains no tag.

## Refreshing the vendored bundles

`src/vendor/engine.bundle.mjs` and `src/vendor/verifier.bundle.mjs` are built in
the neurarch repo and copied here by hand. Nothing in this repo noticed when the
copy went stale: 30 test files and 265 assertions passed for four commits while
`check_design` was returning findings with no `ruleId` and a pre-flight stage
with no memory numbers, because every one of those assertions was about a field
that had not moved.

Two gates now exist, and they cover different halves:

- `npm run check:mcp-vendor` **in the neurarch repo** rebuilds both bundles and
  compares digests (banner normalised, so a rebuild timestamp cannot cause a
  false stale). It is advisory in that repo's pre-push hook.
- `src/lib/vendorContract.test.ts` **here** asserts the fields a caller reads and
  can get nowhere else. It is the one that fails in CI, so it is the one that
  matters.

To refresh:

```bash
cd ~/Projects/neurarch            # a worktree on origin/main, never a feature branch
git fetch origin && git reset --hard origin/main
npm run build:mcp-engine && npm run build:mcp-verifier
cp dist-mcp/*.bundle.mjs ~/Projects/neurarch-mcp/src/vendor/
cd ~/Projects/neurarch-mcp && npm test
```

Build from a checkout on `origin/main`. A feature branch bakes unreleased
behaviour into a published package, and a stale one faked a verifier bug for an
hour on 2026-09-02.

**Before adding an assertion to `vendorContract.test.ts`, check it out on the
bundle it replaces and watch it fail.** Both assertions in that file were written
against a fresh bundle first, and the first draft of one of them asserted
something that had never been true.
