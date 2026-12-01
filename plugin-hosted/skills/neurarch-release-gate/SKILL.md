---
name: neurarch-release-gate
description: Check a change to an open-weight model before it takes GPU time or traffic, with the neurarch MCP tools. Use before launching a training job (peak memory at the batch, the smallest card that holds it, max batch, cost), before a vLLM, SGLang or llama.cpp launch, before a tensor, pipeline or data parallel split, after editing a model's config, after a CUDA out-of-memory error, and when a Hugging Face model is downloaded or upgraded (unpinned downloads, what changed upstream since a revision). Every number comes from a tool result, never from memory of similar models.
---

# Neurarch release gate

The neurarch tools read a model's published configuration and the launch you are about to run, and say
whether it will start, fit and behave as configured. They run no model and predict nothing about
accuracy or quality. Memory figures are calibrated estimates and times are predictions; each result
labels its own basis, so quote that label with the number.

## What to pass

This plugin connects to Neurarch's hosted server, which cannot read files on the user's machine.

- A Hugging Face model: pass `hf_id` (for example `Qwen/Qwen3-8B`).
- A launch: pass the whole command line as `command` (`vllm serve ...`,
  `python -m sglang.launch_server ...`), including any `VAR=value` prefix, plus `gpu` and `gpus`.
- A local file the tool needs (a `config.json`, a `.py` that loads models, a `.neurarch.json`): read it
  and pass its text as `model_source`, or for `check_pins` as `source` with its `filename`. Tell the
  user that this text is sent to the hosted server to answer the call.

Never invent a value a tool asks for. If the batch size, sequence length or card is not in the
conversation or the files, ask once.

## Before a training job launches

Call `size_training_job` with the model, `batch_size`, `seq_len` and the `gpu` the job will reserve.
Quote its verdict line. If it says the job will not fit, change the batch or the card before
launching, using the max batch or smallest card it reports. Never launch past a "will not fit".

## Before a multi-GPU split

Call `check_parallel_layout` with the model and the split (`tp`, `pp`, `dp`, and the batch sizes).
Fix every `block` finding first. Its slowdown and recommended split are predictions; say so.

## Before a serving launch

Call `check_serving_config` with the full `command`, the `gpu` and the number of `gpus`. Fix every
`block` finding before the server starts: a served length past the model's context, a tensor
parallel size the head count does not divide, more ranks than visible GPUs, a quantization the card
cannot run. Report the `info` findings (KV capacity, template notes) as context, not as blockers.

## After editing a model's config

Call `check_edit` with the config before (`base_config`) and after (`config`), and the job's batch
and card. Fix every `block` finding: these edits load and run and are wrong, so nothing else reports
them.

## After a CUDA out-of-memory error

Call `diagnose_oom` with the full error text, the model, `batch`, `seq_len`, and `step` (the
training step it failed on, as a number; 0 if it failed at the start). Apply its first fix. Shrink
the batch only when it names the cause as too big for the card, and then with the gradient
accumulation it names.

## When a model is downloaded or upgraded

- `check_pins` on the file that downloads it: an unpinned `from_pretrained` or `snapshot_download`
  takes whatever the repository holds that day. Suggest pinning `revision` to the commit it reports.
- `model_changes` with `hf_id` (and `since_revision` when the user has a pinned commit): what changed
  upstream, and which changes are breaking (template, tokenizer, config, weights).

## Reporting

Lead with the verdict, then the numbers with their labels, then the fix. If a tool says it could not
read something, say that it was not checked; never report an unchecked item as passing.
