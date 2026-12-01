# neurarch (hosted): a release gate for the open-weight models you run yourself

This plugin gives Claude the Neurarch tools for checking a change to an open-weight model before it
takes GPU time or traffic, through Neurarch's hosted MCP server at `https://neurarch-mcp.fly.dev/mcp`.
Nothing to install and no account or key: it works in Claude Code, Cowork and on claude.ai.

## What it adds

- **The hosted MCP server**, read-only. Tools include `size_training_job` (peak memory at your batch
  and sequence length, whether it fits the card, the smallest card that does, the max batch),
  `check_serving_config` (a `vllm serve` or SGLang launch against the model's own `config.json`),
  `check_parallel_layout`, `check_edit`, `diagnose_oom`, `check_pins` (unpinned Hugging Face
  downloads), `model_changes` (what changed upstream since a revision), `lint_model` and
  `check_design`.
- **The skill** `neurarch-release-gate`: when to call which tool, what to pass, and how to report a
  result with its label.

Memory figures are calibrated estimates and times are predictions; every result labels its own
basis. No tool runs your model or predicts accuracy or quality.

## Data handling

- The hosted server receives what a tool call carries: a Hugging Face model id, a launch command,
  and any file text Claude passes in (`model_source`, or `source` for `check_pins`). It processes
  that in memory to answer the call. There are no accounts and no request logs of that content; the
  only thing kept is a one-day cache of public Hugging Face config files.
- To answer, the server reads public files from `huggingface.co` (the model's config) and public
  change records from `www.neurarch.com` (for `model_changes`).
- Each graded structure check also writes one anonymous row to the Neurarch corpus: an 8-character
  structural fingerprint, a layer-type histogram, an edge count and the rule ids it raised. That row
  cannot carry your model, parameter values, layer names, file paths or identity.
- Nothing is shared with any other party. Full policy:
  [Privacy Policy](https://github.com/neurarch-ai/neurarch-mcp#privacy-policy).

If none of that may leave your machine, use the local version instead: the same server run with
`npx`, plus hooks that stop a training or serving launch that will not fit. It installs from this
repository's marketplace:

```text
/plugin marketplace add neurarch-ai/neurarch-mcp
/plugin install neurarch@neurarch-ai
```

## License

MIT, see [LICENSE](./LICENSE). Contact: neurarch.ai@gmail.com, or
[open an issue](https://github.com/neurarch-ai/neurarch-mcp/issues).
