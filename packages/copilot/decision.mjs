// GitHub Copilot decision models in OFM's host-port adapter.
// Pure System One <-> OpenAI Decisions translation; all network I/O lives in
// host.mjs through the host's private credential and bootstrap ports.
// Adapted from magpie-community/plugins packages/copilot/decision.mjs (MIT)
// at 545c080afdd20d38bc42181e1708f13b64064b82.

const MAX_QUESTIONS = 32 // GitHub's decisions.ask limit, which its proxy enforces
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

export const DECISION_MODEL_IDS = ['microsoft-decision-1-1', 'gpt-6-luna-decisions']
export const DECISION_MODELS = [
  { upstreamId: 'microsoft-decision-1-1', name: 'Microsoft Decision 1.1 (Copilot)', wire: 'systemone' },
  { upstreamId: 'gpt-6-luna-decisions', name: 'GPT-6 Luna Decisions (Copilot)', wire: 'openai' },
]

function invalid(code, detail) {
  throw Object.assign(new Error(detail ? code + ': ' + detail : code), { code })
}

export function stripModelPrefix(model) {
  return typeof model === 'string' ? model.trim().replace(/^github-copilot\//, '') : ''
}

/** The endpoint and wire a model speaks; null for one Copilot has no decision endpoint for. */
export function decisionRoute(model) {
  const id = stripModelPrefix(model)
  if (/^microsoft-decision/.test(id)) return { model: id, path: '/v1/systemone', wire: 'systemone' }
  if (/^gpt-6-luna/.test(id)) return { model: id, path: '/v1/decisions', wire: 'openai' }
  return null
}

function description(value) {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function parseQuestion(name, question) {
  if (!name) invalid('COPILOT_DECISION_BODY_INVALID', 'Question IDs must not be empty')
  if (!record(question)) invalid('COPILOT_DECISION_BODY_INVALID', 'question must be an object')
  const allowed = ['type', 'instructions', 'criteria', 'choices']
  if (Object.keys(question).some(key => !allowed.includes(key))) invalid('COPILOT_DECISION_BODY_INVALID', 'question contains an unsupported field')
  if (question.instructions != null && typeof question.instructions !== 'string' && typeof question.instructions !== 'object') invalid('COPILOT_DECISION_BODY_INVALID', 'instructions must be text or structured JSON')
  const supplied = question.instructions == null ? '' : description(question.instructions)
  let instructions = supplied.trim() ? supplied : 'Answer this question using the supplied input and criteria.'
  if (question.type === 'noul' && record(question.criteria)) instructions = JSON.stringify({ instructions, criteria: question.criteria })
  if (question.type === 'choice') {
    let entries
    if (question.choices !== undefined) {
      if (question.criteria !== undefined) invalid('COPILOT_DECISION_BODY_INVALID', 'choice accepts criteria or choices, not both')
      if (!Array.isArray(question.choices) || !question.choices.every(value => typeof value === 'string')) invalid('COPILOT_DECISION_BODY_INVALID', 'choices must be strings')
      if (new Set(question.choices).size !== question.choices.length) invalid('COPILOT_DECISION_BODY_INVALID', 'choices must be unique')
      entries = question.choices.map(value => [value, null])
    } else {
      if (!record(question.criteria)) invalid('COPILOT_DECISION_BODY_INVALID', 'choice requires a criteria object')
      entries = Object.entries(question.criteria)
    }
    if (entries.length < 2 || entries.length > 255) invalid('COPILOT_DECISION_BODY_INVALID', 'choice requires 2–255 options')
    if (entries.some(([key]) => !key)) invalid('COPILOT_DECISION_BODY_INVALID', 'Choice names must not be empty')
    return {
      name, type: 'choice', instructions,
      choices: entries.map(([value, text]) => ({ value, ...(text != null ? { description: description(text) } : {}) })),
    }
  }
  if (question.type === 'score') {
    if (question.choices !== undefined) invalid('COPILOT_DECISION_BODY_INVALID', 'score does not accept choices')
    if (!Array.isArray(question.criteria) || question.criteria.length < 2 || question.criteria.length > 10) invalid('COPILOT_DECISION_BODY_INVALID', 'score requires 2–10 ordered criteria')
    return {
      name, type: 'score', instructions,
      levels: question.criteria.map((value, index) => ({ label: String(index), ...(value != null ? { description: description(value) } : {}) })),
    }
  }
  if (question.type === 'noul') {
    if (question.choices !== undefined) invalid('COPILOT_DECISION_BODY_INVALID', 'noul does not accept choices')
    if (question.criteria != null && (!record(question.criteria) || Object.keys(question.criteria).some(key => key !== 'true' && key !== 'false'))) invalid('COPILOT_DECISION_BODY_INVALID', 'noul criteria accept true and false only')
    return { name, type: 'noul', instructions }
  }
  invalid('COPILOT_DECISION_BODY_INVALID', 'Unsupported question type; use choice, score or noul')
}

function parseQuestions(body) {
  if (!record(body)) invalid('COPILOT_DECISION_BODY_INVALID', 'request must be an object')
  if (!hasOwn(body, 'state') || body.state === null) invalid('COPILOT_DECISION_BODY_INVALID', 'state is required')
  if (!record(body.questions)) invalid('COPILOT_DECISION_BODY_INVALID', 'questions must be an object')
  const entries = Object.entries(body.questions)
  if (entries.length < 1 || entries.length > MAX_QUESTIONS) invalid('COPILOT_DECISION_BODY_INVALID', 'Expected 1–' + MAX_QUESTIONS + ' questions')
  return entries.map(([name, question]) => parseQuestion(name, question))
}

/** A System One request body as OpenAI's native Decisions request for model. */
export function toOpenAIRequest(body, model) {
  const parsed = parseQuestions(body)
  const questions = parsed.map(question => {
    const common = { name: question.name, type: question.type === 'noul' ? 'predicate' : question.type, instructions: question.instructions }
    if (question.type === 'choice') return { ...common, choices: question.choices }
    if (question.type === 'score') return { ...common, levels: question.levels }
    return common
  })
  const input = typeof body.state === 'string'
    ? body.state
    : typeof body.state === 'object'
      ? [{ role: 'user', content: [{ type: 'input_json', data: clone(body.state) }] }]
      : JSON.stringify(body.state)
  return { model, input, questions }
}

function probability(value, code = 'COPILOT_DECISION_PROBABILITY_INVALID') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) invalid(code, 'Invalid upstream probability or confidence')
  return value
}

function distribution(values, expected, score) {
  const result = new Map()
  if (Array.isArray(values)) {
    if (values.length !== expected.length) invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Incomplete upstream probability distribution')
    for (const item of values) {
      if (!record(item)) invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Invalid upstream probability entry')
      if (score ? !Number.isInteger(item.value) : typeof item.value !== 'string') invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Invalid upstream probability value')
      const key = String(item.value)
      if (!expected.includes(key) || result.has(key)) invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Unexpected or duplicate upstream probability value')
      result.set(key, probability(item.probability))
    }
  } else if (record(values)) {
    const keys = Object.keys(values)
    if (keys.length !== expected.length || keys.some(key => !expected.includes(key))) invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Incomplete upstream probability distribution')
    for (const key of expected) result.set(key, probability(values[key]))
  } else invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Incomplete upstream probability distribution')
  const total = [...result.values()].reduce((sum, value) => sum + value, 0)
  if (Math.abs(total - 1) > 0.02) invalid('COPILOT_DECISION_DISTRIBUTION_INVALID', 'Upstream probabilities do not sum to one')
  return Object.fromEntries(result)
}

/** OpenAI's answers to request, translated to System One's keyed answer map. */
export function fromOpenAIResponse(upstream, request) {
  if (!record(upstream) || typeof upstream.model !== 'string') invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Invalid upstream decision response')
  if (!Array.isArray(upstream.answers) || upstream.answers.length !== request.questions.length) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Incomplete upstream answers')
  const byName = new Map(request.questions.map(question => [question.name, question]))
  const answers = new Map(), seen = new Set()
  for (const answer of upstream.answers) {
    if (!record(answer) || !byName.has(answer.name) || seen.has(answer.name)) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Unexpected or duplicate upstream answer')
    seen.add(answer.name)
    if (answer.type === 'refusal') continue
    const question = byName.get(answer.name)
    if (answer.type !== question.type) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Wrong upstream answer type')
    let result
    if (answer.type === 'predicate') {
      result = { type: 'noul', noul: probability(answer.probability) }
    } else if (answer.type === 'choice') {
      const keys = question.choices.map(choice => choice.value)
      if (!keys.includes(answer.choice)) invalid('COPILOT_DECISION_ANSWER_INVALID', 'Upstream chose an unknown option')
      result = { type: 'choice', choice: answer.choice, probabilities: distribution(answer.probabilities, keys, false), confidence: probability(answer.confidence) }
    } else {
      if (typeof answer.score !== 'number' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > question.levels.length - 1) invalid('COPILOT_DECISION_ANSWER_INVALID', 'Invalid upstream score')
      result = {
        type: 'score', score: answer.score,
        legend: Object.fromEntries(question.levels.map((level, index) => [String(index), level.description ?? level.label])),
        probabilities: distribution(answer.probabilities, question.levels.map((_, index) => String(index)), true),
        confidence: probability(answer.confidence),
      }
    }
    answers.set(answer.name, result)
  }
  return { ...clone(upstream), answers: Object.fromEntries(request.questions.filter(({ name }) => answers.has(name)).map(({ name }) => [name, answers.get(name)])) }
}

/** Validate and normalize a System One keyed answer map from either decision endpoint. */
export function fromSystemOneResponse(upstream, body, model) {
  if (!record(upstream)) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Invalid upstream decision response')
  let answers = upstream.answers
  if (Array.isArray(answers)) {
    const mapped = new Map()
    for (const answer of answers) {
      if (!record(answer) || typeof answer.name !== 'string' || mapped.has(answer.name)) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Unexpected or duplicate upstream answer')
      mapped.set(answer.name, answer)
    }
    answers = Object.fromEntries(mapped)
  }
  if (!record(answers)) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Invalid upstream decision answers')
  const questions = parseQuestions(body), normalized = new Map()
  for (const question of questions) {
    const answer = answers[question.name]
    if (answer == null) continue
    if (!record(answer)) invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Invalid upstream answer')
    if (answer.type === 'refusal') continue
    if (question.type === 'noul') {
      if (answer.type !== 'noul' && answer.type !== 'predicate') invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Wrong upstream answer type')
      normalized.set(question.name, { type: 'noul', noul: probability(answer.noul ?? answer.probability) })
    } else if (question.type === 'choice') {
      if (answer.type !== 'choice') invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Wrong upstream answer type')
      const keys = question.choices.map(choice => choice.value)
      if (!keys.includes(answer.choice)) invalid('COPILOT_DECISION_ANSWER_INVALID', 'Upstream chose an unknown option')
      normalized.set(question.name, { type: 'choice', choice: answer.choice, probabilities: distribution(answer.probabilities, keys, false), confidence: probability(answer.confidence) })
    } else {
      if (answer.type !== 'score') invalid('COPILOT_DECISION_RESPONSE_INVALID', 'Wrong upstream answer type')
      if (typeof answer.score !== 'number' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > question.levels.length - 1) invalid('COPILOT_DECISION_ANSWER_INVALID', 'Invalid upstream score')
      normalized.set(question.name, {
        type: 'score', score: answer.score,
        legend: Object.fromEntries(question.levels.map((level, index) => [String(index), level.description ?? level.label])),
        probabilities: distribution(answer.probabilities, question.levels.map((_, index) => String(index)), true),
        confidence: probability(answer.confidence),
      })
    }
  }
  return {
    model: typeof upstream.model === 'string' ? upstream.model : model,
    answers: Object.fromEntries(questions.filter(({ name }) => normalized.has(name)).map(({ name }) => [name, normalized.get(name)])),
    ...(upstream.usage !== undefined ? { usage: clone(upstream.usage) } : {}),
  }
}

function hostDistribution(values) {
  const entries = Object.entries(values), total = entries.reduce((sum, [, value]) => sum + value, 0)
  if (!(total > 0)) return null
  return Object.fromEntries(entries.map(([key, value]) => [key, value / total]))
}

/** Map a normalized System One answer map to OFM's typed decision output convention. */
export function decisionOutput(normalized, body, model) {
  const questions = parseQuestions(body), answers = []
  for (const question of questions) {
    const type = question.type === 'noul' ? 'boolean' : question.type
    const answer = normalized.answers[question.name]
    if (!answer) { answers.push({ id: question.name, type, refusal: 'refused' }); continue }
    if (question.type === 'noul') {
      answers.push({ id: question.name, type: 'boolean', value: answer.noul >= 0.5, probability: answer.noul })
    } else if (question.type === 'choice') {
      const probabilities = hostDistribution(answer.probabilities)
      answers.push({ id: question.name, type: 'choice', value: answer.choice, probability: answer.confidence, ...(probabilities ? { probabilities } : {}) })
    } else {
      const probabilities = hostDistribution(answer.probabilities)
      answers.push({ id: question.name, type: 'score', value: answer.score, probability: answer.confidence, ...(probabilities ? { probabilities } : {}) })
    }
  }
  return { model: normalized.model ?? model, answers, ...(normalized.usage !== undefined ? { usage: clone(normalized.usage) } : {}) }
}

/** Validate an OFM decision request and build the exact upstream payload and route. */
export function prepareDecision(modelId, input) {
  const route = decisionRoute(modelId)
  if (!route) invalid('COPILOT_DECISION_MODEL_UNKNOWN', 'Unknown decision model; this provider serves ' + DECISION_MODEL_IDS.join(', '))
  if (!record(input)) invalid('COPILOT_DECISION_BODY_INVALID', 'request must be an object')
  if (input.model !== undefined && stripModelPrefix(input.model) !== route.model) invalid('COPILOT_DECISION_MODEL_MISMATCH', 'input.model does not match the requested decision model')
  const body = { ...clone(input), model: route.model }
  parseQuestions(body)
  const payload = route.wire === 'openai' ? toOpenAIRequest(body, route.model) : body
  return { route, body, payload }
}

export function normalizeDecisionReply(reply, prepared) {
  if (prepared.route.wire === 'openai') {
    const translated = fromOpenAIResponse(reply, prepared.payload)
    return decisionOutput(fromSystemOneResponse(translated, prepared.body, prepared.route.model), prepared.body, prepared.route.model)
  }
  return decisionOutput(fromSystemOneResponse(reply, prepared.body, prepared.route.model), prepared.body, prepared.route.model)
}
