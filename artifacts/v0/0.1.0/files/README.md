# Vercel v0

This package targets the v0 Platform API key flow and the four model IDs documented by the pinned source package. It requests text-only, non-tool chat through the v0 private-chat endpoint. The package does not claim model limits, quota, usage, check-in, client tool, image, or project-file support.

The package's Provider API 3 entry exposes the provider descriptor and a strict `request.prepare` method. `createV0ProviderRegistration()` supplies an artifact-bound API-key auth adapter, an exact `https://api.v0.dev/v1/chats` request profile and the vault binding for the `Authorization: Bearer` header. The candidate host already decodes `v0-private-chat/1` responses; credentials stay in the host vault and do not enter prepared requests. A bad key is detected by the upstream request because the source does not document a separate key-validation endpoint.

This is candidate-host wiring evidence only. Production registration, real account validation, model entitlement, and live A/B/A behavior remain `NOT_RUN`.

The exact source package, version, commit, license and capture hashes are recorded in `NOTICE.md`. No source implementation is imported at runtime.
