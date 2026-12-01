# neurarch: a release gate for the models you run yourself, in Claude Code

This plugin checks a change to an open-weight model before it takes GPU time or traffic. It sizes a
training job against the card it names, pre-checks a vLLM or SGLang launch against the model's own
`config.json`, says what changed upstream since the revision you pinned, and reads a CUDA OOM before
you change the batch. Memory figures are calibrated estimates and every result labels its own basis.
Nothing here predicts accuracy or model quality.

## What it installs

- **The MCP server** [`neurarch-mcp`](https://www.npmjs.com/package/neurarch-mcp), started as
  `npx -y neurarch-mcp@<version> --hosted --hf`, pinned to the exact release in
  [`.claude-plugin/plugin.json`](./.claude-plugin/plugin.json). Tools include `size_training_job`,
  `check_serving_config`, `check_parallel_layout`, `diagnose_oom`, `check_pins`, `model_changes`,
  `check_edit`, `lint_model` and `check_design`. Each takes `model_path` (a `.py`, a
  `.neurarch.json`, `zoo:<id>` or `hf:<org/name>`) or `hf_id`.
- **A PreToolUse hook on Bash** ([`hooks/hooks.json`](./hooks/hooks.json)): before a training launch
  (`python train.py`, `accelerate launch`, `torchrun`, `deepspeed`, `sky launch`) it exits 2 with the
  reason when the job will not fit the card it names; before `vllm serve` or
  `python -m sglang.launch_server` it exits 2 on a blocking config finding. Every other command runs
  untouched, and any error is silence (it fails open).
- **A PostToolUse hook on Edit, MultiEdit and Write**: when the edited file names a Hugging Face
  model or a serving launch, it runs the `neurarch` CLI's `gate` on that file (a pinned release,
  fetched with `npx`) and hands a refusal back to the agent. `NEURARCH_ALLOW_EDIT=1` turns it off.
- **The skill** `/neurarch:neurarch-skill`: size the job before it launches, then an evidence-gated
  edit loop over these tools.

## Network and data

Declared in `plugin.json` under `network.hosts`:

- `registry.npmjs.org`: `npx` downloads the pinned `neurarch-mcp` (and, for the edit hook, the
  pinned `neurarch` CLI) the first time they run.
- `huggingface.co`: reads a model's public config files when you name a model by its Hugging Face
  id. It sends the repo id, and your `HF_TOKEN` if you set one, to huggingface.co only.
- `www.neurarch.com`: `model_changes` GETs public change records for the model id you ask about;
  `plan` sends the graph you ask it to plan and `history` sends an 8-character structural
  fingerprint, each only when called. Anonymous structure reporting (`NEURARCH_REPORT=1`) is off
  by default.

Your source code, files and prompts are not sent anywhere else. Nothing is stored beyond local
caches under `~/.cache/neurarch-mcp`. The full policy is the
[Privacy Policy](https://github.com/neurarch-ai/neurarch-mcp#privacy-policy) in the main README.

## Install

```text
/plugin marketplace add neurarch-ai/neurarch-mcp
/plugin install neurarch@neurarch-ai
```

To stay fully offline, or to point the server at one model, configure the server and the hook by
hand instead; the [main README](https://github.com/neurarch-ai/neurarch-mcp#claude-code) shows how.

## License

MIT, see [LICENSE](./LICENSE). Contact: neurarch.ai@gmail.com, or
[open an issue](https://github.com/neurarch-ai/neurarch-mcp/issues).
