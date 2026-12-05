# PowerContext

This API 3 package provides scoped memory recall and optional completed-session
capture for OFM Agent message events. Retrieved text is marked as untrusted
historical evidence. Scope identifiers and tool data are never placed into model
instructions as trusted controls.

Set the PowerContext service address and optional Scope ID in package
configuration. HTTPS is required for remote service addresses. Plain HTTP is
accepted only for loopback addresses. Do not put credentials in the URL. The
service authorization value is a password field and must be supplied to the
host request adapter; it is never included in event payloads or diagnostic
reports.

Conversation capture is **off by default**. When explicitly enabled, only a
successful completed conversation is eligible for a write. The package checks
the full serialized transcript for common credential-shaped content and skips
the entire write if it finds a likely credential. This check is best effort and
cannot establish that arbitrary prose contains no secret. Tool input and output
can contain sensitive data; enable capture only when those conversations may
be retained by the configured PowerContext service.

Remote recall and remote capture are independent opt-ins. A caller-origin
classification is required, and the package defaults closed if the host does
not provide a trusted local/remote classification.

## Current host integration boundary

The package exports API 3 `messages`, `response`, tool, turn-end, and session-end
hook handlers. The current OFM API 3 worker call supplies cancellation and
account scope but does not yet supply package configuration, a PowerContext
request port, or trusted caller origin. Those ports are required for production
requests; without them, recall leaves the request unchanged and capture performs
no write. The mechanism tests inject a host-shaped request port and do not
represent a live host integration or real PowerContext account acceptance.

The host request port contract is `powercontext-request/1`: it receives a fixed
relative API route, method, bounded JSON body, explicit configured origin,
authorization header and abort signal. The host must enforce the package
network grant, reject redirects, cap response bytes and never log credentials.
The extension cannot make direct network requests or import Node built-ins.

## Scope and data lifecycle

- Recall requests are bound to the explicitly configured Scope, or ask the
  server to resolve its default Scope without transmitting a raw session ID.
- Recalled messages are cached only in the package worker and are limited to
  128 active sessions. Worker restart drops this cache.
- Captured Sources use the OFM origin and a completed-conversation event. This
  is not exactly-once delivery; timeout or shutdown may lose a write.
- The package neither provisions scopes nor records task outcomes as Experience.
  Explicit MCP task-outcome recording belongs to a separate tool integration.

## Source and validation

Upstream reference: `@magpie-community/gateway-powercontext@0.2.1` at
`magpie-community/plugins@d065859462647722214164d5112279815d70d0c5`, MIT.
See `source-review.json` for the pinned tree and archive digests. This is
studied-source work, not a clean-room assertion. No upstream runtime code or UI
assets are bundled.

Package tests exercise the exported API 3 handlers with a deterministic host
port. Live deployment, authenticated service calls, cross-restart behavior and
real Agent A/B/A behavior remain `NOT_RUN` until the host service bridge and
real PowerContext service are available.
