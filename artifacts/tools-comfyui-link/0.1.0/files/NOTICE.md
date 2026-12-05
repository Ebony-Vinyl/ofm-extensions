# Source notice

ComfyUI Link is an independently authored OFM API3 tool package informed by
`magpie-comfyui-link@0.2.0` (MIT). The verified npm archive, integrity and shasum
are recorded in source.json. Verification was supplied with this task; no
archive was downloaded again and no repository service was accessed.

No upstream code, runtime, settings panel or dependencies are included or
imported. The four tools retain the resource, native graph, history and image
protocols. Network I/O is delegated exclusively to the trusted host's injected
fetch(url, init) port. Configuration and token-name resolution belong to the
host, via configuration and configurationPort.readToken(name, {signal}).
The package does not read ambient credentials or browser data. Token values
are used only in outbound headers and are not stored in descriptors or logs.

Host-port contract: createComfyUILinkHostServices accepts configuration with
an optional connections map, a required fetch port (or transport.fetch), and
an optional configurationPort with readToken. The network port returns status,
headers (ordinary object or get(name)) and body (a byte async iterable or a
getReader stream). It must enforce granted origins, manual redirects and no
POST retries. Manifest origins are only local defaults; other configured
servers need explicit host grants. The host must decode the manifest's JSON
text configuration before constructing services. createPlugin only declares
the four tools and fails closed without trusted host execution, matching the
existing OFM tool-package pattern. Production wiring remains NOT_CONNECTED.

Pure JavaScript implements base64 and UTF-8 result sizing. A 30-second timer
and listener fan-in combine request cancellation, caller abort/signal and host
cleanup without a sandbox AbortSignal static API. Responses are limited to
16 MiB; serialized tool JSON lines to 31 MiB. Redirects, unsafe path segments,
server credentials/query/fragment and non-image view results are rejected.
Unconfirmed submissions warn to check the original queue/history before retry.

Additional rejection covers prototype-pollution keys, malformed successful
submission responses, unknown configuration/input fields and misplaced name
arguments (including connections). HTTP and transport error bodies are not
reflected into tool errors. These are deliberate hardening beyond the source,
not claims about actual upstream server behavior.

No live ComfyUI verification was performed. Real upstream acceptance is
NOT_RUN; local fixtures and VM execution do not establish product integration.
