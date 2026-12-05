# Source and native configuration boundary

magpie-agent-kaku@0.1.1 (MIT) was reviewed from the locked npm tarball. SHA-512 and SHA-1 matched locked-targets.json.
This OFM implementation is independent. No upstream runtime, bundled dependencies, icons or credentials are imported or redistributed. Existing OFM configuration-agent contracts inform the receipt interface.

Kaku maps simple to model, deep to chat_model, optional memory to memory_curator_model. Set auth_type=api_key and remove fast_model while connected. Omitted memory restores a previously owned value only; otherwise leave it untouched. Restore original managed values only when ownership matches. Preserve TOML comments and unrelated keys. Reopen the overlay or start a new command.

## Required native port

ofm-kaku-configuration/1 is an application-specific contract, not an existing production filesystem capability. The factory requires authorize(request, {signal}) and configuration.execute(preparedRequest, {signal, accountRef, credentialBindings}).
The worker plans only. The current Agent runtime validates onEvent JSON but does not apply it. Host services.run/execute need explicit product integration.
The port authorizes the current caller, package, permission and AccountRef on every operation. It discovers only fixed reviewed targets. It owns symlink/ACL checks, global target locks across factories/accounts, revision checks, private durable recovery journals, idempotent request IDs and atomic writes. Bind gatewayKey privately for connect using credentialRef; never return keys, file contents or raw exceptions.
Return only {action, state: connected|disconnected, revision, changed}. Status is read-only, changed=false. Conflicting, incomplete or partial operations must not return success: use package-prefixed CONCURRENT_EDIT or RECOVERY_CONFLICT. Cancellation prevents uncommitted writes; committed writes retain recovery journals.
Restore uses the previously owned journal scope, never a newly expanded selection. Preserve unrelated settings and manual changes. App discovery, Profile inheritance and actual recovery are required native responsibilities, not implemented worker features.
No historical chat or per-session usage import. realUpstream=NOT_RUN; production=NOT_CONNECTED.
