// Retained pure AES-GCM decoding from the frozen MIT source, host-only; NOTICE.md.
import { createDecipheriv } from "node:crypto"
const ENCRYPTED_V2_PREFIX = "v2enc:", LEGACY_ENCRYPTED_PREFIX = "encrypted:"
const msg = (lang, zh, en) => lang === "zh" ? zh : en
function decryptV2Token(value, keyBuf, lang = "zh") {
  if (typeof value !== "string" || !value) return ""
  if (value.startsWith(LEGACY_ENCRYPTED_PREFIX)) {
    throw Object.assign(
      new Error(
        msg(
          lang,
          "检测到旧版 safeStorage 加密格式，请升级或重新登录 MiniMax Design 桌面端，或改用「粘贴 accessToken」",
          "Detected legacy safeStorage encryption format; update or sign in to MiniMax Design again, or use Paste accessToken",
        ),
      ),
      { code: "unreadable" },
    )
  }
  if (!value.startsWith(ENCRYPTED_V2_PREFIX)) return value
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 32) {
    throw Object.assign(
      new Error(msg(lang, ".token-key 长度异常（应为 32 字节）", ".token-key has an invalid length (expected 32 bytes)")),
      { code: "unreadable" },
    )
  }
  const parts = value.slice(ENCRYPTED_V2_PREFIX.length).split(":")
  if (parts.length !== 3) {
    throw Object.assign(new Error(msg(lang, "v2enc 密文格式异常", "Malformed v2enc ciphertext format")), { code: "unreadable" })
  }
  const [ivB64, tagB64, ctB64] = parts
  const iv = Buffer.from(ivB64, "base64")
  const tag = Buffer.from(tagB64, "base64")
  const ct = Buffer.from(ctB64, "base64")
  if (iv.length === 0 || tag.length !== 16) {
    throw Object.assign(
      new Error(msg(lang, "v2enc IV 或 AuthTag 长度异常", "Invalid v2enc IV or 16-byte AuthTag length")),
      { code: "unreadable" },
    )
  }
  const decipher = createDecipheriv("aes-256-gcm", keyBuf, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8")
}



export { decryptV2Token }
