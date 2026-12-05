import { fail, object, result, text, count, list, identifier } from './guard.mjs'
export const PACKAGE_ID = 'page-chat', VERSION = '0.1.0'
export const PAGE = { id: 'chat', title: 'Chat', entry: 'page/index.html', group: 'Workspace', order: 47, rpcMethods: ['models.list', 'library.list', 'conversations.list', 'conversations.read', 'conversations.save', 'conversations.remove', 'chat.send', 'chat.cancel'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
function messagesOf(raw, code = 'PAGE_INPUT_INVALID') {
  return list(raw, 80, code).map(row => {
    object(row, ['role', 'content', 'images'], ['role', 'content'], code)
    if (!['user', 'assistant'].includes(row.role)) fail(code)
    const content = text(row.content, 65536, true, code), value = { role: row.role, content }
    if (row.images !== undefined) {
      value.images = list(row.images, 4, code).map(image => {
        if (typeof image !== 'string' || image.length > 1000000 || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) fail(code)
        return image
      })
      if (row.role !== 'user') fail(code)
    }
    return value
  })
}
export function conversationOf(raw, code = 'PAGE_INPUT_INVALID') {
  object(raw, ['id', 'title', 'pinned', 'modelId', 'messages'], undefined, code)
  if (typeof raw.pinned !== 'boolean') fail(code)
  return { id: identifier(raw.id, code), title: text(raw.title, 200, false, code), pinned: raw.pinned, modelId: text(raw.modelId, 256, false, code), messages: messagesOf(raw.messages, code) }
}
export function prepareRequest(method, input) {
  if (method === 'chat.send') {
    object(input, ['requestId', 'modelId', 'messages', 'system', 'instructionIds', 'skillIds', 'mcpIds'])
    const messages = messagesOf(input.messages)
    if (!messages.length || messages.at(-1).role !== 'user' || !messages.at(-1).content.trim() && !messages.at(-1).images?.length) fail('PAGE_INPUT_INVALID')
    const selections = Object.fromEntries(['instructionIds', 'skillIds', 'mcpIds'].map(key => {
      const values = list(input[key], 24, 'PAGE_INPUT_INVALID').map(value => identifier(value))
      if (new Set(values).size !== values.length) fail('PAGE_INPUT_INVALID')
      return [key, values]
    }))
    return { requestId: identifier(input.requestId), modelId: text(input.modelId, 256), messages, system: text(input.system, 32768, true), ...selections }
  }
  if (method === 'chat.cancel') { object(input, ['requestId']); return { requestId: identifier(input.requestId) } }
  if (method === 'conversations.read') { object(input, ['id']); return { id: identifier(input.id) } }
  if (method === 'conversations.save') { object(input, ['expectedRevision', 'conversation']); return { expectedRevision: count(input.expectedRevision), conversation: conversationOf(input.conversation) } }
  if (method === 'conversations.remove') { object(input, ['expectedRevision', 'id']); return { expectedRevision: count(input.expectedRevision), id: identifier(input.id) } }
  object(input, []); return {}
}
export function libraryOf(raw) {
  result(raw)
  return Object.fromEntries(['instructions', 'skills', 'mcp'].map(kind => {
    const ids = new Set()
    return [kind, list(raw[kind], 500).map(row => {
      result(row); const id = identifier(row.id, 'PAGE_RESULT_INVALID')
      if (ids.has(id)) fail('PAGE_RESULT_INVALID'); ids.add(id)
      return { id, title: text(row.title, 200, false, 'PAGE_RESULT_INVALID'), ...(kind === 'mcp' ? {} : { content: text(row.content, 32768, true, 'PAGE_RESULT_INVALID') }) }
    })]
  }))
}
// The native engine, not this page, authorizes and executes MCP tools. Raw tool
// arguments, credentials and arbitrary events are never returned to the frame.
export async function readChat(source, { signal } = {}) {
  let terminal = false, error = false, content = '', reasoning = '', seen = false
  const tools = []
  for await (let event of source) {
    if (signal?.aborted) fail('CANCELLED')
    if (terminal) fail('PAGE_RESULT_INVALID')
    if (typeof event === 'string' || ArrayBuffer.isView(event)) {
      try { event = JSON.parse(typeof event === 'string' ? event : new TextDecoder('utf-8', { fatal: true }).decode(event)) } catch { fail('PAGE_RESULT_INVALID') }
    }
    result(event)
    if (event.type === 'text' || event.type === 'reasoning') {
      const part = text(event.text, 65536, true, 'PAGE_RESULT_INVALID')
      if (event.type === 'text') { content += part; seen ||= part.length > 0 } else reasoning += part
      if (content.length + reasoning.length > 262144) fail('PAGE_RESULT_INVALID')
    } else if (event.type === 'tool') {
      if (!['running', 'completed', 'failed'].includes(event.status) || tools.length >= 100) fail('PAGE_RESULT_INVALID')
      tools.push({ name: text(event.name, 128, false, 'PAGE_RESULT_INVALID'), status: event.status })
    } else if (event.type === 'finish' && seen) terminal = true
    else if (event.type === 'error') { terminal = true; error = true }
    else fail('PAGE_RESULT_INVALID')
  }
  if (signal?.aborted) fail('CANCELLED')
  if (!terminal) fail('PAGE_RESULT_INVALID')
  if (error) fail('PAGE_READ_FAILED')
  return { text: content, reasoning, tools }
}
