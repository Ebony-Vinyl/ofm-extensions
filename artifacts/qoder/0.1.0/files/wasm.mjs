// Retained and narrowed OFM wasm-bindgen bridge; see NOTICE.
import { readFileSync } from 'node:fs'
const WASM_PATH = new URL('./qoder-auth-wasm.wasm', import.meta.url)
const IMPORT_MODULE = './qoder_auth_wasm_bg.js'
/** 已实例化的 glue（每个进程一份，WASM 实例无状态可复用）。 */
let gluePromise = null;
/** 建立（或复用）WASM glue。 */
async function getGlue() {
    gluePromise ??= createGlue();
    return gluePromise;
}
/** 真正实例化 WASM 并接好 import。 */
async function createGlue() {
    const bytes = readFileSync(WASM_PATH);
    const module = await WebAssembly.compile(bytes);
    let exports = {};
    let cachedHeap = null;
    let cachedView = null;
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
    const encoder = new TextEncoder();
    const heap = () => {
        if (cachedHeap === null || cachedHeap.byteLength === 0) {
            cachedHeap = new Uint8Array(exports.memory.buffer);
        }
        return cachedHeap;
    };
    const view = () => {
        if (cachedView === null || cachedView.buffer !== exports.memory.buffer) {
            cachedView = new DataView(exports.memory.buffer);
        }
        return cachedView;
    };
    const readString = (ptr, len) => decoder.decode(heap().subarray(ptr >>> 0, (ptr >>> 0) + len));
    /** 对象堆（与官方 `wW` 一致：1024 个 undefined，再 push 四个哨兵）。 */
    const objects = new Array(1024).fill(undefined);
    objects.push(undefined, null, true, false);
    let firstFree = objects.length;
    const heapObject = (index) => objects[index];
    const pushObject = (value) => {
        if (firstFree === objects.length)
            objects.push(objects.length + 1);
        const index = firstFree;
        firstFree = objects[index];
        objects[index] = value;
        return index;
    };
    const takeObject = (index) => {
        const value = heapObject(index);
        // 索引 < 1028 是哨兵（undefined/null/true/false），不可回收
        if (index >= 1028) {
            objects[index] = firstFree;
            firstFree = index;
        }
        return value;
    };
    let lastLength = 0;
    const writeString = (text) => {
        const encoded = encoder.encode(text);
        const ptr = exports.__wbindgen_export2(encoded.length, 1) >>> 0;
        heap().subarray(ptr, ptr + encoded.length).set(encoded);
        lastLength = encoded.length;
        return ptr;
    };
    /**
     * Allocate, run, and hand every input buffer to the wasm export.
     *
     * ⚠️ **Do not free these buffers from JS.** The Qoder exports take their
     * `&str` parameters **by ownership** (wasm-bindgen passes `String`, and the
     * Rust side drops it before returning), so the wasm already released them.
     * Freeing again here is a double free: the Rust allocator panics and the
     * whole instantiation traps with `RuntimeError: unreachable`, which surfaces
     * at the plugin boundary as a bare `unreachable` error with no code — the
     * request never leaves the machine (issue #895).
     *
     * Evidence (measured with the shipped `qoder-auth-wasm.wasm`, no account
     * needed): calling an export and then freeing the same pointer panics every
     * time, while handing 100 × 200 KiB inputs to an export leaves the heap flat
     * — the wasm does reclaim them. The real per-request growth issue #826 saw
     * came from `QoderContext` / `RequestResult` (see `dispose` and
     * `prepareInfer`), not from input buffers.
     */
    const withStrings = (texts, invoke) => {
        const pointers = [];
        const lengths = [];
        for (const text of texts) {
            pointers.push(writeString(text));
            lengths.push(lastLength);
        }
        return invoke(pointers, lengths);
    };
    const callString = (invoke) => {
        let ptr = 0;
        let len = 0;
        const stack = exports.__wbindgen_add_to_stack_pointer(-16);
        try {
            invoke(stack);
            const v = view();
            ptr = v.getInt32(stack + 0, true);
            len = v.getInt32(stack + 4, true);
            const isError = v.getInt32(stack + 12, true);
            if (isError)
                throw takeObject(v.getInt32(stack + 8, true));
            return readString(ptr, len);
        }
        finally {
            exports.__wbindgen_add_to_stack_pointer(16);
            if (ptr)
                exports.__wbindgen_export4(ptr, len, 1);
        }
    };
    const callPointer = (invoke) => {
        const stack = exports.__wbindgen_add_to_stack_pointer(-16);
        try {
            invoke(stack);
            const v = view();
            const ptr = v.getInt32(stack + 0, true);
            const isError = v.getInt32(stack + 8, true);
            if (isError)
                throw takeObject(v.getInt32(stack + 4, true));
            return ptr;
        }
        finally {
            exports.__wbindgen_add_to_stack_pointer(16);
        }
    };
    /** wasm-bindgen 的「调用 JS 函数并捕获异常」包装。 */
    const guard = (fn, args) => {
        try {
            fn(...args);
        }
        catch (error) {
            exports.__wbindgen_export(pushObject(error));
        }
    };
    const imports = {
        __wbindgen_object_drop_ref: (a) => takeObject(a),
        __wbindgen_object_clone_ref: (a) => pushObject(heapObject(a)),
        __wbindgen_cast_0000000000000001: (a, e) => pushObject(heap().subarray(a >>> 0, (a >>> 0) + e)),
        __wbindgen_cast_0000000000000002: (a, e) => pushObject(readString(a, e)),
        __wbg_set_08463b1df38a7e29: (a, e, t) => pushObject(heapObject(a).set(heapObject(e), heapObject(t))),
        // ⚠️ 这两个签名**方向相反**：一个写 wasm 内存，一个调 JS 对象。
        // 写反会得到 Rust panic `unreachable`。
        __wbg_getRandomValues_d49329ff89a07af1: (...a) => guard((x, y) => {
            globalThis.crypto.getRandomValues(heap().subarray(x >>> 0, (x >>> 0) + y));
        }, a),
        __wbg_getRandomValues_c44a50d8cfdaebeb: (...a) => guard((x, y) => {
            ;
            heapObject(x).getRandomValues(heapObject(y));
        }, a),
        __wbg_crypto_38df2bab126b63dc: (a) => pushObject(heapObject(a).crypto),
        __wbg_process_44c7a14e11e9f69e: (a) => pushObject(heapObject(a).process),
        __wbg_versions_276b2795b1c6a219: (a) => pushObject(heapObject(a).versions),
        __wbg_node_84ea875411254db1: (a) => pushObject(heapObject(a).node),
        __wbg_require_b4edbdcf3e2a1ef0: (...a) => guard(() => pushObject(module), a),
        __wbg_msCrypto_bd5a034af96bcba6: (a) => pushObject(heapObject(a).msCrypto),
        __wbg_randomFillSync_6c25eac9869eb53c: (...a) => guard((x, y) => {
            ;
            heapObject(x).randomFillSync(takeObject(y));
        }, a),
        __wbg_call_d578befcc3145dee: (...a) => guard((fn, self, arg) => {
            const target = heapObject(fn);
            pushObject(target.call(heapObject(self), heapObject(arg)));
        }, a),
        __wbg_new_with_length_9cedd08484b73942: (a) => pushObject(new Uint8Array(a >>> 0)),
        __wbg_length_0c32cb8543c8e4c8: (a) => heapObject(a).length,
        __wbg_prototypesetcall_3e05eb9545565046: (a, e, t) => {
            Uint8Array.prototype.set.call(heap().subarray(a >>> 0, (a >>> 0) + e), heapObject(t));
        },
        __wbg_subarray_0f98d3fb634508ad: (a, e, t) => pushObject(heapObject(a).subarray(e >>> 0, t >>> 0)),
        __wbg_new_99cabae501c0a8a0: () => pushObject(new Map()),
        __wbg_now_88621c9c9a4f3ffc: () => Date.now(),
        __wbg_static_accessor_GLOBAL_THIS_a1248013d790bf5f: () => pushObject(globalThis),
        __wbg_static_accessor_GLOBAL_f2e0f995a21329ff: () => pushObject(globalThis),
        __wbg_static_accessor_SELF_24f78b6d23f286ea: () => globalThis.self === undefined ? 0 : pushObject(globalThis.self),
        __wbg_static_accessor_WINDOW_59fd959c540fe405: () => globalThis.window === undefined ? 0 : pushObject(globalThis.window),
        __wbg___wbindgen_throw_81fc77679af83bc6: (p, l) => {
            throw new Error(readString(p, l));
        },
        __wbg_Error_2e59b1b37a9a34c3: (p, l) => pushObject(new Error(readString(p, l))),
        __wbg___wbindgen_is_object_40c5a80572e8f9d3: (id) => {
            const v = heapObject(id);
            return typeof v === 'object' && v !== null;
        },
        __wbg___wbindgen_is_string_b29b5c5a8065ba1a: (id) => typeof heapObject(id) === 'string',
        __wbg___wbindgen_is_function_49868bde5eb1e745: (id) => typeof heapObject(id) === 'function',
        __wbg___wbindgen_is_undefined_c0cca72b82b86f4d: (id) => heapObject(id) === undefined,
    };
    const instance = await WebAssembly.instantiate(module, { [IMPORT_MODULE]: imports });
    exports = instance.exports;
    return {
        exports,
        heap,
        view,
        readString,
        writeString,
        withStrings,
        lastLength: () => lastLength,
        heapObject,
        pushObject,
        takeObject,
        callString,
        callPointer,
    };
}
/**
 * 生成运行时鉴权字段（`encrypt_user_info` / `key`）。
 *
 * 这两个字段是服务端识别用户身份的依据，后续 `QoderContext` 需要它们。
 */
export async function generateRuntimeAuthFields(user) {
    const g = await getGlue();
    const payload = JSON.stringify({
        uid: user.uid,
        security_oauth_token: user.securityOauthToken,
        organization_id: user.organizationId ?? '',
        organization_tags: user.organizationTags ?? [],
        data_policy_agreed: user.dataPolicyAgreed ?? false,
    });
    const raw = g.withStrings([payload], ([a], [aLen]) => g.callString((stack) => {
        g.exports.generate_runtime_auth_fields(stack, a, aLen);
    }));
    return JSON.parse(raw);
}
