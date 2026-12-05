# Source notice

This is an independent OFM API3 implementation informed by
`magpie-search-mix@0.2.0`, declared MIT in its package.json. The upstream
archive was verified against the locked digest before any file was read; npm
tarball integrity/shasum are recorded as not applicable where the retrieval path
was an archive rather than the npm registry, and are never fabricated.

Multi-source search aggregation tool.

No upstream runtime, Magpie code, local credentials or browser data are
imported. OFM owns the tool adapter, input validation, request construction and
result merging. Network access is delegated to the trusted host transport port;
the package itself performs no direct network I/O.

Unavailable usage or quota values are reported as `unknown` with `null`
components rather than zero, so a missing measurement is never presented as a
real measurement.

No live upstream verification was performed; real behavior remains NOT_RUN and
production wiring remains NOT_CONNECTED.
