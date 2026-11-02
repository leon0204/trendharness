---
description: "Resolve business model aliases into captured DSH provider selections without owning transport or credentials."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-alias

English | [中文](README.zh.md)

## Summary

Choose models by business purpose while retaining the existing DSH adapters. Configure each alias with a provider, model, and optional reasoning effort. Resolve a new Agent selection or prepare a single model request; unknown aliases fail explicitly, and prepared calls retain their captured route. Credentials, streaming, and retry policies remain owned by the LLM runtime and its consumers.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount this service through a profile patch when business consumers need stable names for changeable model routes. The LLM service and each referenced adapter must be mounted separately.

```yaml
- name: '@deepseek-ai/dsh-llm-alias'
  config:
    aliases:
      agent:
        provider: deepseek-official
        model: deepseek-flash
```

`resolve(alias)` returns an immutable selection without network I/O. `prepare(alias, controls, signal, requiredInput)` captures that selection and delegates to `ctx.llm.prepareCall`; use the returned config when streaming. Explicit controls override alias reasoning effort. The caller still owns conversation history and durable recording.

A changed Config affects the next resolution. Existing Agents retain their recorded concrete model selection; alias edits do not reroute an in-flight call or silently change resumed sessions. The configuration catalog lists [accepted fields](../../../docs/config-catalog.md#deepseek-aidsh-llm-alias).

Unknown aliases fail with `UNKNOWN_MODEL_ALIAS`; whitespace-only selections fail with `INVALID_MODEL_ALIAS`. Missing required input capabilities fail with `UNSUPPORTED_ALIAS_INPUT` before model dispatch. Provider, credential, and cancellation errors retain their DSH identity. No failure starts an automatic fallback or additional retry.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The service reads one volatile alias dictionary per resolution and returns only non-secret selection fields. The DSH prepared-call handle pins the adapter generation. Service disposal removes `ctx.llmAliases`; it does not dispose the independently owned adapters. See [source](src/index.ts).

</details>

<a id="further-exploration"></a>
## Further Exploration

- [LLM service](../llm/README.md) — prepared calls and stream semantics.
- [Agent defaults](../../core/agent-default-model/README.md) — consumer of resolved selections.
- [LLM subsystem](../../../docs/subsystems/llm-streaming.md) — model capabilities and configuration.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the concrete model selection supplied to the caller; this service contributes no prompt, tool schema, or message.

#### KV Cache effect

Resolving an alias adds no request tokens. Selecting a different provider or model may lose provider-side cache reuse; unchanged captured selections leave request assembly to the caller.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Aliases are one-level mappings; there are no alias chains, provider fallback, or health-based routing.
- The service does not implement source ingestion, video generation, or a remote business API.
- Capability checks rely on adapter declarations; they do not validate vision or long-context quality.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
