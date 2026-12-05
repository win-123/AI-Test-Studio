# API Import

Convert captured HTTP traffic and OpenAPI 3.x JSON documents into reviewable API request assets. The package is a pure parser: it does not make network requests, resolve credentials, or execute imported requests.

## Supported inputs

- HAR 1.2: imports request method, URL, headers, query parameters, request body, and optional expected response status.
- OpenAPI 3.0 and 3.1 JSON: imports each supported HTTP operation, the first server URL, path/query/header parameters, request-body examples or schema samples, and the first successful response status.
- Local JSON Pointer references are resolved for path items, parameters, schemas, request bodies, examples, and responses.

## Redaction and review

Sensitive headers, query parameters, and JSON body properties are redacted by default. URL userinfo is removed from HAR requests. OpenAPI security declarations and unsupported cookie parameters produce review warnings; authentication material must be configured separately through the Host credential store. Imported assets with redactions or warnings require human review before replay.

Pass `{ redactSensitive: false }` only for a controlled offline import where retaining secret values is explicitly intended. Do not use this option for untrusted files or persist unredacted imports in shared artifacts.

## Usage

```ts
import { importHar, importOpenApi } from '@ai-test-studio/api-import'

const harResult = importHar(harDocument)
const openApiResult = importOpenApi(openApiDocument)
```

Both functions return normalized `ApiRequestCase[]`, structured import issues, and counts for entries, skipped operations, and redacted values. OpenAPI assets identify their source path, HTTP method, and optional operation ID.

## Known Limitations and Deferred Work

- OpenAPI YAML input is not parsed; convert it to JSON before importing.
- Only OpenAPI 3.x is accepted. Swagger 2.0 conversion is not included.
- External references, callbacks, webhooks, links, multipart file uploads, cookie parameter injection, and advanced serialization styles are not expanded.
- One server URL is selected (operation-level first, otherwise document-level first); server selection and variable editing belong to the workspace.
- Schema-derived request bodies are examples for review, not guaranteed-valid test data. Generated values require human review.
- The importer does not infer credentials from security schemes or store secrets.

The API replay package owns network policy, request execution, and secret resolution. The Desktop Host owns authorization and credential access.
