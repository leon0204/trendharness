---
kind: upgrade-guide
description: Specialized test configuration paths and root project document paths have moved.
---

# Update repository paths

English | [中文](guide.zh.md)

## Change

Specialized Vitest configurations and their shared helper live in `config/vitest/`. The root `vitest.config.ts` remains the default unit-test entry. Existing pnpm test commands keep their names and select the relocated files. Scripts that pass a root configuration filename directly must update that path.

Project guidance lives under `docs/project/`; the local product setup guide is `trendharness/SETUP.md`. Root README files describe trendHarness. Source packages, saved sessions, credentials and deployment configuration paths have not moved.

## Migration

1. Replace direct paths such as `vitest.snapshot.config.ts` with `config/vitest/snapshot.config.ts`; the same mapping applies to `bench`, `e2e`, `expected`, `web`, `web.perf` and `web-stress`. The shared helper is `config/vitest/shared.ts`.
2. Update bookmarks: `TRENDHARNESS.md` becomes `trendharness/SETUP.md`; `BRAND_GUIDELINES.md`, `CONTRIBUTING.md` and `SAFETY.md` become `docs/project/brand-guidelines.md`, `contributing.md` and `safety.md`. Chinese counterparts and pairing records move with them. `BENCHMARK.md` becomes `benchmarks/running.md`.
3. Run an existing focused test through its pnpm command and check that repository paths still resolve. Read the root README for product setup and business-code entry points.
