---
kind: upgrade-guide
description: Marketing configuration now requires explicit generation quality.
---

# Configure marketing quality

English | [中文](guide.zh.md)

## Change

Marketing profiles require `quality` settings. New Pavo canvas Agent plans capture `modelSelection: agent` and resolution targets without concrete models; explicit generation retains model defaults. Historical plans remain readable. Existing generation jobs can still resume. Historical plans without quality must be prepared again before their first generation. Older readers that reject unknown plan fields cannot read the new quality-bearing records; do not downgrade the marketing plugin against those records.

## Migration

1. Add the following block under the marketing plugin’s `config` in your profile patch, including any local override that replaces the whole configuration:

```yaml
quality:
  videoModel: seedance-2-0
  videoResolution: fhd
  imageModel: nano2
  imageResolution: hd
  exportResolution: fhd
```

2. Restart the profile and check the marketing plugin settings. Prepare a new plan and verify its summary includes 1080p generation, 1080×1920 export and 2K reference images. Pavo canvas Agent selects models and maps the goals to supported parameters. Harness does not precheck models or bind them in CLI input. Preview and first submission of older explicit plans also delegate selection without rewriting the records; existing jobs retain their original submission.
