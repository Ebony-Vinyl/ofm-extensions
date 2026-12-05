# Source and native configuration boundary

magpie-vetta@0.2.1 (MIT) was reviewed from the locked npm tarball. SHA-512 and SHA-1 matched locked-targets.json.
This OFM implementation is independent. No upstream runtime, bundled dependencies, icons or credentials are imported or redistributed. Existing OFM configuration-agent contracts inform the receipt interface.

Vetta writes providers.ofm in ~/.vetta/agent/models.json. Transform supplied metadata, clamp output to known context, filter none/off reasoning levels, convert known per-token prices to per-million prices, and deduplicate routing groups. source=magpie is only the documented Vetta 0.6.27+ read-only ownership compatibility marker; no Magpie runtime is required. Restore the owned provider unit, preserving other providers.

## Required native port

ofm-vetta-configuration/1 is an application-specific contract, not an existing production filesystem capability. The factory requires authorize(request, {signal}) and configuration.execute(preparedRequest, {signal, accountRef, credentialBindings}).
The worker plans only. The current Agent runtime validates onEvent JSON but does not apply it. Host services.run/execute need explicit product integration.
The port authorizes the current caller, package, permission and AccountRef on every operation. It discovers only fixed reviewed targets. It owns symlink/ACL checks, global target locks across factories/accounts, revision checks, private durable recovery journals, idempotent request IDs and atomic writes. Bind gatewayKey privately for connect using credentialRef; never return keys, file contents or raw exceptions.
Return only {action, state: connected|disconnected, revision, changed}. Status is read-only, changed=false. Conflicting, incomplete or partial operations must not return success: use package-prefixed CONCURRENT_EDIT or RECOVERY_CONFLICT. Cancellation prevents uncommitted writes; committed writes retain recovery journals.
Restore uses the previously owned journal scope, never a newly expanded selection. Preserve unrelated settings and manual changes. App discovery, Profile inheritance and actual recovery are required native responsibilities, not implemented worker features.
No historical chat or per-session usage import. realUpstream=NOT_RUN; production=NOT_CONNECTED.
