# Workflow

English | [中文](workflow.zh.md)

The workflow seam lets an agent run a model-written orchestration SCRIPT that starts subagents. Like [subagent](subagent.md) it is **one optional capability**, not part of the agent loop, so its types and operations live here rather than in [core.md](core.md). Like bash, it permits ONE engine implementation per context to provide `ctx.workflowEngine`; there is no named-provider registry (a second engine replaces the first through plugin configuration rather than running beside it).

Service Definition: [dsh-workflow](../../packages/workflow/workflow) (`ctx.workflowEngine` and the vocabulary below). [dsh-workflow-ptc](../../packages/workflow/workflow-ptc) executes the VM and helpers through the shared Node PTC process runtime under the calling Session's file policy. The consumers are [dsh-tool-workflow](../../packages/workflow/tool-workflow) and the opt-in [dsh-tool-ralph](../../packages/experimental/tool-ralph). [Workflow sandbox reuse](../../.agents/notes/implemented/architecture/2026-09-13-workflow-ptc-sandbox-reuse.md) owns execution choices; the [dynamic-workflows reference](../../packages/workflow/workflow/README.md) owns script semantics.

Sources: browser-safe vocabulary in [`packages/workflow/workflow/src/types.ts`](../../packages/workflow/workflow/src/types.ts), Host request and live-run handles in [`runtime-types.ts`](../../packages/workflow/workflow/src/runtime-types.ts).

[News video editing](../../packages/workflow/news-video/README.md) uses retrieved report images and continuous narration independently of the recurring-character drama workflow. Shared Pavo submissions accept local `referenceFiles` and optional retrieved HTTPS `referenceUrls`; URL images attach after local files. The workflow owns source attribution, consent and durable recovery.

## The start request

What a caller asks for when starting a run. The ordinary workflow tool builds this from the model's `{ script, meta, args }` call plus the calling agent; specialized consumers may also select one engine-wide `subagentProvider` and lower `maxTotalAgents` for the run, but the script cannot observe or replace either policy. `meta` and `args` are plain JSON DATA (the engine validates `meta` against its schema and rejects loud BEFORE anything runs — no script text is ever evaluated to obtain it). `parent` is REQUIRED — every child the script starts is attributed to it, and cwd, lineage, and depth pass through the [subagent seam](subagent.md).

```ts type-equiv
/**
 * What a caller asks for when starting a workflow run. `meta` and `args` are
 * plain JSON data by the seam contract. `parent` is required because every
 * `agent()` spawned by the script is attributed to that live Agent.
 */
interface WorkflowStartRequest {
  /** The plain-JS script body (top-level await allowed; ends with `return <json-value>`). */
  script: string
  /** The workflow's identity block, as plain JSON data (shape-validated by the engine). */
  meta: WorkflowMeta
  /** Optional input exposed verbatim to the script as the `args` global. */
  args?: unknown
  /** Optional engine-wide child-provider override for this run. */
  subagentProvider?: string
  /** Optional per-run total-child ceiling. */
  maxTotalAgents?: number
  /** The agent on whose behalf the run executes (parent of every child). */
  parent: Agent
  /** Cancels the run when aborted. */
  signal?: AbortSignal
}
```

## The workflow's identity: `WorkflowMeta`

The identity block carried as data on the start request (the tool's `meta` parameter; the field vocabulary matches the Claude Code dynamic-workflows meta block). `phases` is progress vocabulary only: `phase()` calls match titles for observers; no execution structure is implied.

```ts type-equiv
/**
 * The script's identity block, provided as plain JSON data alongside the
 * script body (the model-facing tool carries it as its `meta` parameter) and
 * validated by the engine before the body runs. `name`/`description` are
 * required; the rest is optional annotation. The field vocabulary matches the
 * Claude Code dynamic-workflows meta block.
 */
interface WorkflowMeta {
  /** Short kebab-case workflow name (display + persistence key). */
  name: string
  /** One-line description of what the workflow does. */
  description: string
  /** Optional guidance on when this workflow applies (shown in listings). */
  whenToUse?: string
  /** Optional phase declarations matched by `phase()` calls. */
  phases?: WorkflowPhase[]
}
```

## The terminal result: `WorkflowResult`

The outcome of one run, resolved by `WorkflowRun.result`. `value` is the script's materialized return value — plain host-realm JSON data (`null` when the script returned nothing) — meaningful only for `completed`. `stopReason` is a CLOSED union (engine-owned; consumers may exhaust it): `completed` | `cancelled` | `error`. A non-`completed` reason carries the failure in `error`, and the consumer maps it to an `isError` tool result rather than reporting partial output as success.

```ts type-equiv
/**
 * The outcome resolved by a live workflow run. `value` is
 * the script's materialized return value (plain host-realm JSON data; `null`
 * when the script returned `undefined`) — meaningful only for `completed`.
 * A non-`completed` reason carries the failure in `error`; the consumer maps
 * it to an `isError` tool result rather than reporting partial output.
 */
interface WorkflowResult {
  /** The script's return value (host JSON data; `null` for no return). */
  value: unknown
  /** Why the run settled. */
  stopReason: WorkflowStopReason
  /** The failure message (present iff `stopReason` is not `completed`). */
  error?: string
  /**
   * How many `agent()` calls the run accepted over its whole lifetime. On a
   * graceful settlement this is the script-side count (calls still queued for
   * a concurrency slot included); on a termination path (cancellation or
   * process failure) it degrades to the host-observed count — calls queued
   * inside a terminated script are unknowable then.
   */
  agentsStarted: number
}
```

## A live run: `WorkflowRun`

The consumer awaits `result`, may `cancel` during execution, and must `dispose` on every path. `result` never rejects: script failure resolves with `stopReason: 'error'`, and cancellation with `'cancelled'`. The PTC engine has no overall elapsed deadline; it immediately aborts the managed process when cancelled. Disposal awaits process and child cleanup under their provider contracts, without an independent workflow cleanup deadline.

```ts type-equiv
/**
 * Holder-owned live workflow. `result` never rejects; consumers may cancel
 * and must call idempotent `dispose()` to await script and child quiescence.
 */
interface WorkflowRun {
  readonly id: WorkflowRunId
  /** The validated meta block available before the script body runs. */
  readonly meta: WorkflowMeta
  readonly result: Promise<WorkflowResult>
  /** Cancel the run and its children. */
  cancel(reason?: string): void
  /** Cancel if needed and await script and child cleanup. */
  dispose(): Promise<void>
}
```

## Failure discipline: `WorkflowError.fatal`

Hook misuse inside a script — bad arguments, unknown/deferred `agent()` options, a schema outside the [structured-output subset](../../packages/core/tools/README.md), a tripped cap, a seam start failure, cancellation — throws a `WorkflowError` with `fatal: true`. The `parallel()`/`pipeline()` combinators RE-THROW fatal errors instead of mapping the item to `null`: a typo'd option must kill the script loudly, never dissolve into something that reads as an ordinary child failure. The per-item `null` is reserved for child-run failures (a non-`completed` stop reason) and ordinary in-stage script errors.

## Events

The `workflow/*` events (`workflow/start`, `workflow/phase`, `workflow/log`, `workflow/agent-start`, `workflow/agent-end`, `workflow/end` — see the [events catalog](#cordis-surface)) are **observe-only** emits carrying DATA SNAPSHOTS: every payload starts with `WorkflowRunInfo` (id + meta), never the live `WorkflowRun`, so a subscriber cannot gain `cancel`/`dispose`, and `workflow/end` deliberately omits the result value (a listener observing outcomes must not receive a mutable alias of the caller's result). Every emit is per-listener contained — a throwing subscriber is logged, never propagated, and cannot starve the listeners registered after it — and every listener receives its own payload clone, so mutating it corrupts neither the engine nor other listeners; the containment mirrors `subagent/start`/`subagent/end`.

## Durable Chat records

The top-level `dsh-tool-workflow` consumer projects display facts into its calling parent Session without changing execution ownership. It writes `tool-workflow/run-start` after a run is accepted, pairs member start and end by `runId + seq`, and writes `tool-workflow/run-end` only after the result is known and disposal reaches quiescence. Nested transport calls write no record. The first append failure disables later writes for that run, so the log remains empty or a legal continuous prefix and the tool result is unchanged.

The record protocol allows one start per run, positive unique member sequences, paired member endings, no run ending with open members, and no updates after the run ending. A missing member ending or run ending at the log tail is valid interruption evidence rather than corruption.

`dsh-client-ui-workflow-run` folds the four events through the Conversation Node engine into one `workflow-run` Chat node anchored at the run-start sequence, after the original workflow tool node. Phase groups come only from actual member starts and preserve exact strings, including the distinction between an omitted phase and `''`. Closed Locations turn missing terminal facts into interrupted presentation. The [UI package README](../../packages/client/ui-workflow-run/README.md) owns disclosure, status, and same-parent local navigation behavior.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmediamusic--mediamusic"></a>

### `ctx.mediaMusic` — `MediaMusic`

Imports are bounded and serialized; changing defaults never mutates saved plans.

```ts cordis-catalog
/** Read available tracks and the persistent default for a workflow.
 * @param scope Workflow name, such as news.
 * @returns Retained choices; an unconfigured workflow has no music.
 */
@Remote async list(scope: string): Promise<MusicSnapshot>

/** Save a workflow default after validating the selected imported track.
 * @param scope Workflow name; selection only affects future plans.
 * @param trackId Library identity, or null to disable music.
 * @param gainDb Music level relative to normalized audio, from -40 to -6 dB.
 * @returns Durable choice; failure leaves the previous default unchanged.
 */
@Remote choose(scope: string, trackId: MusicTrackId | null, gainDb: number): Promise<MusicChoice>

/** Import an uploaded audio file; decoding and probing precede library publication.
 * @param name User-facing filename; never used as a filesystem path.
 * @param base64 Exact file bytes encoded as base64, bounded before decoding.
 * @returns Stable content identity; importing identical bytes does not duplicate a track.
 */
@Remote importAudio(name: string, base64: string): Promise<MusicTrack>

/** Return a normalized, bounded audio preview from the retained library.
 * @param id Existing track identity.
 * @returns M4A data URL suitable for an audio element; arbitrary host paths are not accepted.
 */
@Remote async preview(id: MusicTrackId): Promise<string>
```

Source: [`packages/workflow/media-postprocess/src/music.ts`](../../packages/workflow/media-postprocess/src/music.ts)

<a id="ctxmediapostprocess--mediapostprocessruntime"></a>

### `ctx.mediaPostprocess` — `MediaPostprocessRuntime`

Shared rendering runtime used by independent media tools and business plugins.

```ts cordis-catalog
/** Burn supplied captions into a new file; cancellation removes unpublished output and never changes the source.
 * @param owner Conversation owning the output directory.
 * @param cwd Authorized source-file working directory.
 * @param request Explicit video and planned caption timeline.
 * @param signal Cancellation of the entire local operation.
 * @returns Probed MP4, editable SRT/ASS and an execution manifest. No audio-sync claim is made.
 */
render(owner: SessionId, cwd: string, request: SubtitleRequest, signal: AbortSignal): Promise<SubtitleResult>

/** Decode an immutable copy and retain sampled frames for a separate visual review.
 * @param owner Conversation owning the evidence.
 * @param cwd Authorized source-file directory.
 * @param source Exact returned video or authorized local file.
 * @param request Explicit frame sampling budget.
 * @param signal Cancels download, decoding and sampling.
 * @returns Measured metadata, content hash and frame paths; no semantic or audio-sync verdict.
 */
inspect(owner: SessionId, cwd: string, source: SubtitleRequest['source'], request: VideoInspectionRequest, signal: AbortSignal): Promise<VideoInspection>

/** Normalize and retain uploaded audio without trusting its filename or extension.
 * @param name Display label only.
 * @param bytes Uploaded audio bytes.
 * @param limits Music library limits.
 * @param signal Import cancellation.
 * @returns Content identity and measured duration after successful decoding.
 */
importMusic(name: string, bytes: Uint8Array, limits: MusicConfig, signal: AbortSignal): Promise<MusicTrack>

/** Read an imported audio preview; IDs cannot address other files.
 * @param id Validated library track identity.
 * @param maxBytes Maximum retained preview bytes.
 * @param signal Read cancellation.
 * @returns Browser-playable normalized audio data URL.
 */
musicPreview(id: MusicTrackId, maxBytes: number, signal: AbortSignal): Promise<string>

/** Resolve a retained music file for an external provider upload, without exposing arbitrary paths.
 * @param id Frozen library identity from a saved plan.
 * @param signal Cancellation before dispatch.
 * @returns Provider-compatible MP3 path in the subprocess filesystem; missing files reject before generation.
 */
musicFile(id: MusicTrackId, signal: AbortSignal): Promise<string>

/** Add selected music while copying video packets and retaining the original narration.
 * @param owner Conversation owning the result.
 * @param cwd Authorized working directory for a local video input.
 * @param source Video without existing music; embedded music cannot be separated here.
 * @param choice Frozen library selection and mixing levels.
 * @param signal Cancellation covering download, mixing and verification.
 * @returns New MP4 and manifest; the original video remains unchanged.
 */
mixMusic(owner: SessionId, cwd: string, source: SubtitleRequest['source'], choice: MusicChoice, signal: AbortSignal): Promise<MusicMixResult>

/** Abort and drain subprocesses before withdrawing the service.
 * @returns Resolution after every owned render has removed partial files.
 */
async dispose(): Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/workflow/media-postprocess/src/runtime.ts`](../../packages/workflow/media-postprocess/src/runtime.ts)

<a id="ctxnews--newscollector"></a>

### `ctx.news` — `NewsCollector`

One mounted news library; collection does not invoke a language or video model.

```ts cordis-catalog
/** Query retained news and source health without collecting again.
 * @param query Date, source, category, text and paging filters.
 * @returns One bounded page, including source and last-success information.
 */
@Remote async list(query: NewsQuery): Promise<NewsSnapshot>

/** Read the source-provided text saved for an article.
 * @param id Article identity returned by list.
 * @returns Retained content, which can be a feed excerpt rather than a complete report.
 */
@Remote async read(id: NewsArticleId): Promise<NewsArticle>

/** Prepare original article text and images before opening a creation draft.
 * @param id Article identity returned by list.
 * @returns Cached materials with source dates, retrieval time and coverage warnings; concurrent callers share one fetch.
 */
@Remote async prepare(id: NewsArticleId): Promise<NewsPreparedArticle>

/** Read one image of an article from its local copy, saving it first when needed.
 * @param id Article identity returned by list.
 * @param url Image address listed in the article's prepared materials; other addresses are refused.
 * @returns Data URL for an image element.
 */
@Remote async image(id: NewsArticleId, url: string): Promise<string>

/** Start or join collection; disconnecting a caller does not cancel shared collection.
 * @returns Resolution when all enabled sources have settled; per-source failures are in list results.
 */
@Remote async refresh(): Promise<void>

/** Save source and scheduling edits with optimistic revision checking.
 * @param settings Complete replacement using the originally loaded revision.
 * @returns Resolution after durable save; rejected edits preserve the previous settings.
 */
@Remote async save(settings: NewsSettings): Promise<void>

/** Stream retained pages with coalesced invalidations and bounded idle refreshes.
 * @param query Same page selection as list.
 * @param signal Cancels this subscriber only.
 * @returns Current page first, then changes; listeners and timers are released on cancellation.
 */
@Remote({ mode: 'stream' }) async *watch(query: NewsQuery, signal: AbortSignal): AsyncIterable<NewsSnapshot>
```

Source: [`packages/workflow/news-collector/src/index.ts`](../../packages/workflow/news-collector/src/index.ts)

<a id="ctxpavomedia--pavomediaservice"></a>

### `ctx.pavoMedia` — `PavoMediaService`

Canvas operations; workflow consumers own consent, durable reservations and recovery.

```ts cordis-catalog
/** Create a dedicated canvas without starting paid media generation.
 * @param title Human-readable project title.
 * @param signal Cancellation of the creation request.
 * @returns The actual created canvas and optional project link.
 */
createCanvas(title: string, signal: AbortSignal): Promise<{ canvasId: MediaCanvasId; projectUrl?: string }>

/** Validate executable and live account before reserving a paid submission.
 * @param signal Cancellation of preflight.
 * @returns The live provider account identifier, never credentials.
 */
preflight(signal: AbortSignal): Promise<string>

/** Submit exactly once; an uncertain response must be recovered, never resubmitted.
 * @param input Persisted operation identity and resolved production prompt.
 * @param signal Cancellation of waiting; it does not cancel the remote operation.
 * @returns Provider receipt or a failure whose outcome may be unknown.
 */
submit(input: MediaSubmission, signal: AbortSignal): Promise<MediaReceipt>

/** Answer the current review once; callers persist the resolved reply before dispatch.
 * @param input Explicit user choices and the CLI-derived reply operation identity.
 * @param signal Cancellation of waiting, not remote execution.
 * @returns Reply receipt; uncertain outcomes must use resume with input.operationId.
 */
reply(input: MediaReply, signal: AbortSignal): Promise<MediaReceipt>

/** Start one explicitly requested follow-up in the same conversation after a terminal receipt.
 * @param input Reserved operation and continuation instruction, persisted before dispatch.
 * @param signal Cancellation of waiting, not remote work.
 * @returns New turn receipt; recover an uncertain outcome with its reserved operation ID.
 */
continue(input: MediaContinuation, signal: AbortSignal): Promise<MediaReceipt>

/** Recover the existing operation without creating another generation.
 * @param operationId Persisted provider operation identifier.
 * @param signal Cancellation of this bounded wait.
 * @returns Latest provider receipt.
 */
resume(operationId: MediaOperationId, signal: AbortSignal): Promise<MediaReceipt>
```

Source: [`packages/workflow/media-pavo/src/media.ts`](../../packages/workflow/media-pavo/src/media.ts)

<a id="ctxworkflowengine--workflowengine-abstract-seam"></a>

### `ctx.workflowEngine` — `WorkflowEngine` (abstract seam)

Workflow Service Definition contract. Invalid requests throw before publication; a live run is holder-owned, its result never rejects, and disposal waits for script and child cleanup. Lifecycle listener failures are contained, and `workflow/end` fires exactly once as the result settles.

```ts cordis-catalog
/**
 * Parse and execute a workflow script.
 * @param request - the script, its `args`, the parent agent, and an
 *   optional cancel signal.
 * @returns the live run; its `result` resolves when the script settles.
 */
abstract start(request: WorkflowStartRequest): WorkflowRun
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="news-events"></a>

### `news/*` events

<a id="newschanged--emit"></a>

#### `news/changed` — emit

News records or collection state changed.

```ts cordis-catalog
/** News records or collection state changed.
 * @mode emit
 */
'news/changed'(): void
```

Source: [`packages/workflow/news-collector/src/index.ts`](../../packages/workflow/news-collector/src/index.ts)

<a id="workflow-events"></a>

### `workflow/*` events

<a id="workflowagent-end--emit"></a>

#### `workflow/agent-end` — emit

One `agent()` call settled (clean result, child failure, or run cancellation). Paired with Events['workflow/agent-start'] by `agent.seq`, exactly once per started call on every stop path — on an engine termination path the end is engine-synthesized with outcome `'cancelled'`.

```ts cordis-catalog
/**
 * One `agent()` call settled (clean result, child failure, or run
 * cancellation). Paired with {@link Events['workflow/agent-start']} by
 * `agent.seq`, exactly once per started call on every stop path — on an
 * engine termination path the end is
 * engine-synthesized with outcome `'cancelled'`.
 * @param info - the run's identity snapshot.
 * @param agent - the call identity plus its outcome.
 * @mode emit
 */
'workflow/agent-end'(info: WorkflowRunInfo, agent: WorkflowAgentEndInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowagent-start--emit"></a>

#### `workflow/agent-start` — emit

One `agent()` call established a published child run. Paired with Events['workflow/agent-end'] by `agent.seq`. A call that never receives a published run from the provider emits neither event in this pair.

```ts cordis-catalog
/**
 * One `agent()` call established a published child run. Paired with
 * {@link Events['workflow/agent-end']} by `agent.seq`. A call that never
 * receives a published run from the provider emits neither
 * event in this pair.
 * @param info - the run's identity snapshot.
 * @param agent - the call's sequence number, label, phase, and child id.
 * @mode emit
 */
'workflow/agent-start'(info: WorkflowRunInfo, agent: WorkflowAgentInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowend--emit"></a>

#### `workflow/end` — emit

A workflow run settled (any stop reason). Fired when WorkflowRun.result resolves. Paired with Events['workflow/start'].

```ts cordis-catalog
/**
 * A workflow run settled (any stop reason). Fired when
 * {@link WorkflowRun.result} resolves. Paired with
 * {@link Events['workflow/start']}.
 * @param info - the run's identity snapshot.
 * @param result - the outcome data (stop reason, error, agent count) —
 *   deliberately WITHOUT the result value (see {@link WorkflowResultInfo}).
 * @mode emit
 */
'workflow/end'(info: WorkflowRunInfo, result: WorkflowResultInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowlog--emit"></a>

#### `workflow/log` — emit

The script emitted a narration line (a `log(message)` call).

```ts cordis-catalog
/**
 * The script emitted a narration line (a `log(message)` call).
 * @param info - the run's identity snapshot.
 * @param message - the logged message, verbatim.
 * @mode emit
 */
'workflow/log'(info: WorkflowRunInfo, message: string): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowphase--emit"></a>

#### `workflow/phase` — emit

The script entered a phase (a `phase(title)` call) — progress grouping for observers; no execution semantics.

```ts cordis-catalog
/**
 * The script entered a phase (a `phase(title)` call) — progress grouping
 * for observers; no execution semantics.
 * @param info - the run's identity snapshot.
 * @param title - the phase title, verbatim.
 * @mode emit
 */
'workflow/phase'(info: WorkflowRunInfo, title: string): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowstart--emit"></a>

#### `workflow/start` — emit

A workflow run started — the script's meta block validated, the body about to execute. Paired with Events['workflow/end'].

```ts cordis-catalog
/**
 * A workflow run started — the script's meta block validated, the body
 * about to execute. Paired with {@link Events['workflow/end']}.
 * @param info - the run's identity snapshot (id + meta).
 * @mode emit
 */
'workflow/start'(info: WorkflowRunInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)
<!-- END GENERATED cordis-surface -->
