# JoyCode source and verification

OFM's API3 adapter is independently assembled from the JoyCode gateway behavior documented by `@magpie-community/opencode-joycode-auth` (MIT, Copyright (c) 2026 kasisama). The reviewed upstream snapshot is pinned by the archive hash recorded in source.json and is not distributed in this package: earlier revisions carried it under `reference-temporary/`, which has been removed from the package and from the build inputs. Its own historical account results do not validate this OFM implementation.

The JD IDE gateway's public client signing constant is used solely for protocol compatibility; the private account ticket is injected by the trusted host signer. Trademarks belong to their owners. No WorkBuddy, CodeBuddy, Huawei-family code or credentials are included.

Implemented: explicit ptKey import with upstream user-info verification; refresh revalidates the same ticket; live account model/protocol/feature metadata, tenant credit multipliers, separate quota buckets, full native request bodies, unsigned public plans and account-bound private signing. Unknown limits and pricing remain unknown. There is no silent model fallback.

Pending integration: the production package-factory list must select `createJoyCodeHostServices`. Browser login needs a generic host callback port supporting JoyCode's `authKey`, `authPort`, `pt_key`, `loginType` and optional tenant fields. The current OAuth callback's state/code contract cannot safely impersonate this flow, so browser login is not advertised yet. The profile-declared `responseTransformId: joycode-framing` binds `normalizeFraming` before the host's existing shared SSE/JSON parser. It only removes the extra JoyCode SSE layer and rejects HTTP-200 bare JSON business errors; it is not another event parser. Profile `queryValues` fixes each gateway function ID so same-path endpoints are unambiguous.

No authorized real account was used. Local fixture, build and contract checks are not evidence of real upstream availability; browser login, real tools/images/streaming and quota behavior remain NOT_RUN. No check-in endpoint is known or advertised. No signed registry or publication was modified.
