# Source notice

Reference: `@magpie-community/agent-cowork@0.1.1`, declared license
`MIT` in its local package.json. Source repository
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/cowork`. Reviewed exclusively from the
provided local sparse checkout. No network or GitHub API was used. npm tarball
integrity and shasum are not applicable to this source retrieval and are not invented.

This is an independent MIT-licensed OFM implementation, not a translation or
runtime import of the upstream program. No upstream source, application binary,
icon, parser bundle or launcher is shipped. Product names and compatibility
namespace values identify interoperated applications; no affiliation is implied.

The agent does not perform native writes itself. `onEvent` reports `applied: false`
and returns a plan; an authorized host must supply the native configuration port.
The port owns fixed-path discovery, version/platform checks, symlink/ACL protection,
private key binding, per-account durable journal, atomic revisions, idempotency,
conflict detection and restoration. No user credentials or browser data were read.
Session end observes only and never disconnects automatically.

Application semantics and known limitations:

Independent pure catalog reconciliation replaces seed.mjs network/filesystem/CLI logic. The host supplies the agent-visible normalized catalog and a redacted settings snapshot; no /v1/models request, personal file read or environment lookup occurs in the package.

Preserves array-shaped customModels/customModelProviders, display-name selection, recorded-entry-only relabel/effort refresh/removal, opt-in stale pruning and selected-entry retention. Manual/foreign entries are never claimed merely by providerId or URL. Missing/corrupt ownership records after a prior installation must fail recovery, never be guessed or adopted silently.

Native host must verify Windows desktop marker/default .codely home, app closed, readable selection and record, journal both files plus ownership metadata atomically, and merge redacted provider records without discarding private fields. Moved CODELY_CLI_HOME and terminal .codely-cli are not covered.

Upstream sets unknown contextLength to 8192 and can duplicate a repeated newly-added model; OFM omits unknown limits and deduplicates catalog IDs. It selects an existing personal model by its displayName rather than silently writing an unreachable model ID.

Cowork 2.1.6-stable ignores extras.thinkingEfforts in its UI according to the upstream README; the package preserves that data shape but does not promise a switchable reasoning picker. Real application verification remains NOT_RUN.

These are configuration-ingress plans and native receipt messages, not an upstream
model execution protocol. Production wiring remains NOT_CONNECTED, native writes
NOT_READY and real upstream/application acceptance NOT_RUN. See source.json.
