# Vercel v0

This package targets the v0 Platform API key flow and the four model IDs documented by the pinned source package. It requests text-only, non-tool chat through the v0 private-chat endpoint. The package does not claim model limits, check-in, client tool, image, or project-file support.

The package's Provider API 3 entry exposes the provider descriptor and a strict `request.prepare` method. `createV0ProviderRegistration({ artifactDigest, ...ports })` supplies an artifact-bound API-key auth adapter, exact request profiles for `https://api.v0.dev/v1/chats` and `GET https://api.v0.dev/v1/user/billing`, and the vault binding for the `Authorization: Bearer` header. The candidate host already decodes `v0-private-chat/1` responses; credentials stay in the host vault and do not enter prepared requests. A bad key is detected by the upstream request because the source does not document a separate key-validation endpoint.

Host `usage.read` reads the monthly balance and reset time, plus the separate Gift balance and earliest reported expiration when v0 provides them. Expired Gift grants are excluded from the displayed total. Billing failures return a safe error snapshot without repeating the upstream response body or showing a zero balance.

This is candidate-host wiring evidence only. Production registration, real account validation, model entitlement, and live A/B/A behavior remain `NOT_RUN`.

The exact source package, version, commit, license and capture hashes are recorded in `NOTICE.md`. No source implementation is imported at runtime.
