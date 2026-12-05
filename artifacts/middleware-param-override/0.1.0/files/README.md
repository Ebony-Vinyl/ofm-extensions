# Param Override

API3 native middleware. Open the package Settings page and paste a New API `param_override` object, then Save. Empty settings do nothing. The page uses the owner MessagePort and revision CAS; settings are restored during host initialization. No network or credential access is required.

Plain keys are applied before ordered operations. Retained source behavior covers escaped/wildcard/negative-index paths; set/delete/move/copy; prepend/append; prefix/suffix trimming and ensuring; case/space transforms; replace and Go-style regex replacement; recursive object pruning; OR/AND, inversion and missing-key conditions; explicit HTTP rejections. Header/retry operations intentionally do nothing, matching source scope. Replies and SSE events are passed through unchanged.

`createParamOverrideHostServices` supplies `services.hooks.handle`, owner `services.pages.rpc`, and private `middleware.transformRequest`. The messages hook receives a body (or `{request: body}` / `{body}`), trusted `hostDerived`, `model`, `protocol`, `path`, `stream`, `agent` and cancellation. Intentional rejection calls trusted `context.reject({status,message})`; a host missing that port gets cancellation rather than a false successful rewrite. Same-provider model changes require host-visible catalog resolution and account allowlist checks. Cross-provider remapping is not provided by the current host.

Rules run in disposable bounded workers, with at most 16 concurrent transformations and a 400ms execution deadline. Excessive, invalid or failed transformations retain the original input; cancellation propagates. Own-property traversal and unsafe-path rejection prevent prototype access. The preview uses the saved rules and sends no upstream traffic.

Verification: `node --test packages/middleware-param-override/tests/native.test.mjs`. Actual candidate installation/gateway execution is integrated and checked by the platform owner, separately from these package fixtures.
