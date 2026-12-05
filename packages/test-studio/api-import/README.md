---
description: "Import HAR 1.2 captures and OpenAPI 3.x JSON documents as redacted, reviewable API request assets for the Test Studio workspace."
kind: "package-library"
---

# @ai-test-studio/api-import

English | [中文](README.zh.md)

## Summary

Import captured HTTP traffic and OpenAPI 3.x JSON documents into reviewable API request assets. The importer normalizes methods, URLs, headers, query parameters, request bodies, and expected response status. It performs no network requests and does not resolve credentials or execute imported requests.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Use this library when an API test workspace needs to turn a HAR capture or an OpenAPI 3.x JSON contract into editable request assets. HAR import preserves captured request details. OpenAPI import creates request drafts from operations, parameters, examples, and schema samples.

```ts
import { importHar, importOpenApi } from '@ai-test-studio/api-import'

const captured = importHar(harDocument)
const contract = importOpenApi(openApiDocument)
```

Both functions return normalized requests, structured issues, and counts for imported entries, skipped entries, and redacted values. Imported requests with redactions or warnings require human review before replay.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package separates format-specific parsing from the shared `ApiRequestCase` asset type. HAR parsing retains capture locations and optional response expectations. OpenAPI parsing expands supported operations and local JSON Pointer references, then creates request drafts from explicit examples or bounded schema samples.

Sensitive headers, query parameters, and JSON body properties are redacted by default. URL userinfo is removed from HAR captures. OpenAPI security declarations and unsupported cookie parameters produce review warnings; authentication material must be configured separately through the Host credential store.

The API replay package owns network policy, request execution, and secret resolution. The Desktop Host owns authorization and credential access.

</details>

## Further Exploration

- [API Replay](../api-replay/README.md) — execute imported requests under Host-owned network policy.
- [AI Test Studio Client Plugin](../../client/ui-test-studio/README.md) — import requests, configure environments, and run API workflows.

## Known Limitations and Deferred Work

- OpenAPI YAML input is not parsed; convert it to JSON before importing.
- Swagger 2.0, external references, callbacks, webhooks, links, multipart file uploads, cookie injection, and advanced parameter serialization are not expanded.
- The importer selects the first applicable server URL. Server selection and variable editing belong to the workspace.
- Schema-derived request bodies are drafts, not guaranteed-valid test data. Review them before replay.
- The importer does not infer credentials from security schemes or store secrets.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
