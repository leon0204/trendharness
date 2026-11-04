---
kind: upgrade-guide
description: Marketing configuration now requires explicit generation quality.
---

# Configure marketing quality

English | [中文](guide.zh.md)

## Change

Marketing profiles require `quality` settings. New Pavo canvas Agent plans capture `modelSelection: agent` and resolution targets with an optional `preferredVideoModel` copied from `quality.videoModel`; explicit generation retains model bindings. Old Agent plans without the preference remain valid and do not acquire current defaults. Historical plans remain readable. Existing generation jobs can still resume. Historical plans without quality must be prepared again before their first generation. Older readers that reject unknown plan fields cannot read the new quality-bearing records; do not downgrade the marketing plugin against those records.

`defaultDurationSeconds` is a live configuration field so planning and the settings summary read the same value. YAML still uses a number; TypeScript consumers of the plugin Config read it with `.get()`.

## Migration

1. Add the following block under the marketing plugin’s `config` in your profile patch, including any local override that replaces the whole configuration:

```yaml
resolutionCeiling: hd
maxDurationSeconds: 30
quality:
  videoModel: seedance-2-0-fast
  videoResolution: hd
  imageModel: nano2
  imageResolution: hd
  exportResolution: hd
```

2. Restart the profile and check the marketing plugin settings. Prepare a new plan and verify its summary includes HD generation, 720×1280 export, HD reference images (2K for the configured image model) and the Fast video preference. Unsubmitted plans above the configured ceiling or duration limit must be prepared again; existing jobs remain recoverable. These are targets; Pavo canvas Agent checks capabilities and must explain substitutions or unmet goals. It decides splitting and actual parameters. Harness does not precheck models or bind them in CLI input. Preview and first submission of older explicit plans also delegate selection without rewriting the records; existing jobs retain their original submission.
