// OFM's package-local canonical Chat projection. No provider credential or network work occurs here.
const clone = value => JSON.parse(JSON.stringify(value))
const fail = code => { throw Object.assign(new Error(code), { code }) }
const text = value => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(part => ['text', 'input_text', 'output_text'].includes(part?.type)).map(part => part.text ?? '').join('\n') : ''
export function responsesInput(body) {
  const { messages, max_tokens, max_completion_tokens, reasoning_effort, stream_options, ...out } = clone(body)
  out.input = messages.flatMap(message => {
    if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.tool_call_id, output: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }]
    const items = []
    if (message.content != null) items.push({ role: message.role, content: typeof message.content === 'string' ? message.content : message.content.map(part => {
      if (part.type === 'text') return { type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text }
      if (part.type === 'image_url') return { type: 'input_image', image_url: typeof part.image_url === 'string' ? part.image_url : part.image_url?.url, ...(part.image_url?.detail ? { detail: part.image_url.detail } : {}) }
      return part
    }) })
    for (const call of message.tool_calls ?? []) items.push({ type: 'function_call', call_id: call.id, name: call.function?.name, arguments: typeof call.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function?.arguments ?? {}) })
    return items
  })
  if (max_tokens !== undefined || max_completion_tokens !== undefined) out.max_output_tokens = max_completion_tokens ?? max_tokens
  if (reasoning_effort !== undefined) out.reasoning = { ...(out.reasoning ?? {}), effort: reasoning_effort }
  if (Array.isArray(out.tools)) out.tools = out.tools.map(tool => tool.function ? { type: 'function', ...tool.function } : tool)
  if (out.tool_choice?.function?.name) out.tool_choice = { type: 'function', name: out.tool_choice.function.name }
  return out
}
export function anthropicInput(body) {
  const { messages, max_completion_tokens, max_output_tokens, reasoning_effort, stream_options, ...out } = clone(body), system = [], list = []
  for (const message of messages) {
    if (['system', 'developer'].includes(message.role)) { system.push(...(typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? [])); continue }
    if (message.role === 'tool') { list.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }] }); continue }
    if (!['user', 'assistant'].includes(message.role)) fail('NATIVE_ROLE_UNSUPPORTED')
    const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : (message.content ?? []).map(part => {
      if (part.type !== 'image_url') return part
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url
      if (typeof url !== 'string') fail('NATIVE_IMAGE_INVALID')
      const data = /^data:([^;]+);base64,(.+)$/s.exec(url)
      return { type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } }
    })
    for (const call of message.tool_calls ?? []) { let input; try { input = typeof call.function?.arguments === 'string' ? JSON.parse(call.function.arguments) : call.function?.arguments ?? {} } catch { fail('NATIVE_TOOL_ARGUMENTS_INVALID') }; content.push({ type: 'tool_use', id: call.id, name: call.function?.name, input }) }
    list.push({ role: message.role, content })
  }
  out.messages = list; if (system.length) out.system = [...(Array.isArray(out.system) ? out.system : typeof out.system === 'string' ? [{ type: 'text', text: out.system }] : []), ...system]
  out.max_tokens = max_completion_tokens ?? max_output_tokens ?? out.max_tokens ?? 8192
  if (reasoning_effort !== undefined) out.output_config = { ...(out.output_config ?? {}), effort: reasoning_effort }
  if (Array.isArray(out.tools)) out.tools = out.tools.map(tool => tool.function ? { name: tool.function.name, description: tool.function.description ?? '', input_schema: tool.function.parameters ?? { type: 'object' } } : tool)
  if (out.tool_choice === 'auto' || out.tool_choice === 'required' || out.tool_choice === 'none') out.tool_choice = { type: out.tool_choice === 'required' ? 'any' : out.tool_choice }
  if (out.tool_choice?.function?.name) out.tool_choice = { type: 'tool', name: out.tool_choice.function.name }
  return out
}
