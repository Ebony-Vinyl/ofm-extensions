# Source notice

This package adapts the pure param-override middleware from `@magpie-community/middleware-param-override@0.1.0`, community source commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/param-override`. Copyright (c) 2026 magpie-community contributors; MIT license reproduced in LICENSE. The source behavior cases are retained under tests/.

OFM independently supplies API3 hooks, private host services, cancellation and bounded worker execution, owner settings and persistence. No Magpie runtime, account storage, private package import or local bridge is used. The prior OFM param-override cap and model-filter were inspected: their narrower legacy behavior remains unchanged and is not used at runtime.

Engine changes: own-property/prototype-safe traversal and exact-rule storage; work executes in a disposable worker with a hard deadline, bounded inputs and explicit cancellation. Invalid or timed-out transforms preserve the original request.
