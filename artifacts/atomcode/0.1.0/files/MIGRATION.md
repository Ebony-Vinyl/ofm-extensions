# AtomCode migration

The OFM package identity is `atomcode` at version `0.1.0`; the reviewed upstream identity is `@magpie-community/opencode-atomcode-auth@0.3.1`. Existing OFM credentials are scoped by `[packageId, providerId, accountId]` and are never read from Magpie or an OpenCode profile.

During install or upgrade, hosts must preserve the OFM credential reference and account ID. Migration from an upstream CLI login is explicit and read-only through `atomcode-cli-import`; the host chooses a profile and passes only the selected credential to this package. Unrecognised files, account IDs, or revisions fail closed. Rollback leaves the previous OFM credential revision intact.

Live migration, login, model calls, quota, and check-in remain `NOT_RUN` until a host with the registered `atomcode-signing-v1` signer and real account evidence is available.
