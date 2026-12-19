import path from 'node:path'
import { pathToFileURL } from 'node:url'
const authorityRoot = process.env.OFM_HOST_ROOT ? pathToFileURL(path.resolve(process.env.OFM_HOST_ROOT) + path.sep) : new URL('../../../../dsh-our-free-model/', import.meta.url)
const { decodeAnthropic } = await import(new URL('src/plugin-platform/adapters/sse.mjs', authorityRoot).href)
export const adapters = { sse: { decodeAnthropic } }
