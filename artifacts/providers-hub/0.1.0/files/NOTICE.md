# Providers Hub source notice

This OFM Provider API 3 package is an independent implementation informed by static protocol review of `magpie-providers-hub@0.13.6` (MIT), repository https://github.com/Gyl1219/magpie-providers-hub, revision `270a8cc13cf8d977780fef2fdf603603f7ecb198`.

No upstream runtime, dependencies, browser automation, personal credential discovery, or Magpie private account services are imported or bundled. Provider identifiers, model identifiers, endpoint names, and protocol constants identify their respective services; inclusion does not imply endorsement or affiliation.

Credentials are explicitly supplied by the account owner and applied through host credential bindings or private signing callbacks. All HTTP goes through host ports. Portable digest primitives implement FIPS 180-4 / RFC 1321 / RFC 2104 and are checked against published vectors; MD5 and SHA-1 are used only where required by the reviewed upstream wire protocols.

All eleven provider adapters are locally fixture-tested. Real upstream acceptance is NOT_RUN. Authentication UI, automatic token refresh, AStudio model-config/key acquisition, and product registration/distribution are not provided by this package. Detailed limitations and checksum provenance are recorded in `source.json`.
