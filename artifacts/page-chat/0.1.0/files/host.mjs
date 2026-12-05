import { PAGE, prepareRequest, conversationOf, libraryOf, readChat } from './protocol.mjs'
import { fail, portMethod, modelList, savedLibrary, commitLibrary, createJobs } from './guard.mjs'
import { createScopedHost } from './host-runtime.mjs'
export function createHostServices({ modelCatalog, library, chatEngine, settings, timeoutMs = 180000 } = {}) {
  const jobs = createJobs()
  const readModels = signal => portMethod(modelCatalog, 'list')({ signal })
  return createScopedHost({ page: PAGE, prepare: prepareRequest, timeoutMs, async dispatch(method, input, ctx) {
    if (method === 'models.list') return { models: modelList(await readModels(ctx.signal)) }
    if (method === 'library.list') {
      const value = libraryOf(await portMethod(library, 'read')({ signal: ctx.signal }))
      return Object.fromEntries(Object.entries(value).map(([key, rows]) => [key, rows.map(row => ({ id: row.id, title: row.title }))]))
    }
    if (method === 'chat.cancel') return jobs.cancel(input.requestId)
    if (method === 'chat.send') return jobs.run(input.requestId, ctx, async job => {
      const models = modelList(await readModels(job.signal)), model = models.find(row => row.id === input.modelId)
      if (!model) fail('CHAT_MODEL_DENIED')
      if (!model.images && input.messages.some(row => row.images?.length)) fail('CHAT_IMAGES_DENIED')
      const catalog = libraryOf(await portMethod(library, 'read')({ signal: job.signal }))
      const selected = (kind, ids) => ids.map(id => { const row = catalog[kind].find(row => row.id === id); if (!row) fail('CHAT_LIBRARY_DENIED'); return row })
      const system = [input.system, ...selected('instructions', input.instructionIds).map(row => row.content), ...selected('skills', input.skillIds).map(row => row.content)].filter(Boolean).join('\n\n')
      const mcpIds = selected('mcp', input.mcpIds).map(row => row.id)
      job.alive()
      const source = await portMethod(chatEngine, 'execute')({ requestId: input.requestId, modelId: input.modelId, messages: input.messages, system, mcpIds, maxToolRounds: 8 }, { signal: job.signal })
      return { requestId: input.requestId, modelId: input.modelId, ...await readChat(source, job) }
    })
    const saved = await savedLibrary(settings, 'conversations', value => conversationOf(value, 'PAGE_RESULT_INVALID'), ctx.signal)
    if (method === 'conversations.list') return { revision: saved.revision, conversations: saved.rows.map(({ id, title, pinned, modelId }) => ({ id, title, pinned, modelId })) }
    const id = input.id ?? input.conversation.id, selected = saved.rows.find(row => row.id === id)
    if (method === 'conversations.read') { if (!selected) fail('PAGE_NOT_FOUND'); return { revision: saved.revision, conversation: selected } }
    if (saved.revision !== input.expectedRevision) fail('PAGE_CONFLICT')
    if (method === 'conversations.remove' && !selected) fail('PAGE_NOT_FOUND')
    const rows = saved.rows.filter(row => row.id !== id)
    if (method === 'conversations.save') rows.push(input.conversation)
    if (rows.length > 50) fail('CHAT_LIBRARY_FULL')
    const revision = await commitLibrary(settings, saved.revision, { conversations: rows }, ctx)
    return { revision, ...(method === 'conversations.save' ? { conversation: input.conversation } : { removed: id }) }
  } })
}
export const createChatHostServices = createHostServices
