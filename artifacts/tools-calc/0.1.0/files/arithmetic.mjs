const DIGITS = 4096
export function calcError(code) { throw Object.assign(new Error(code), { code }) }
const magnitude = n => n < 0n ? -n : n
function divisor(a, b) { a = magnitude(a); b = magnitude(b); while (b !== 0n) { const remainder = a % b; a = b; b = remainder } return a || 1n }
function bounded(n) { if (magnitude(n).toString().length > DIGITS) calcError('CALC_OVERFLOW'); return n }
function fraction(numerator, denominator = 1n) {
  if (denominator === 0n) calcError('CALC_DIVIDE_BY_ZERO')
  if (denominator < 0n) { numerator = -numerator; denominator = -denominator }
  const common = divisor(numerator, denominator)
  return { numerator: bounded(numerator / common), denominator: bounded(denominator / common) }
}
const plus = (a, b) => fraction(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator)
const minus = (a, b) => plus(a, { numerator: -b.numerator, denominator: b.denominator })
const times = (a, b) => fraction(a.numerator * b.numerator, a.denominator * b.denominator)
const divided = (a, b) => fraction(a.numerator * b.denominator, a.denominator * b.numerator)
const compare = (a, b) => { const n = a.numerator * b.denominator - b.numerator * a.denominator; return n < 0n ? -1 : n > 0n ? 1 : 0 }
function power(base, exponent) {
  if (exponent.denominator !== 1n) calcError('CALC_INTEGER_REQUIRED')
  let remaining = magnitude(exponent.numerator)
  if (remaining > 10000n) calcError('CALC_OVERFLOW')
  let value = fraction(1n), factor = exponent.numerator < 0n ? divided(value, base) : base
  while (remaining > 0n) { if (remaining % 2n === 1n) value = times(value, factor); remaining /= 2n; if (remaining > 0n) factor = times(factor, factor) }
  return value
}
function numericLiteral(token) {
  const clean = token.replaceAll('_', '')
  if (/^0[xob]/i.test(clean)) return fraction(BigInt(clean))
  const parts = /^(\d*\.?\d*)(?:e([+-]?\d+))?$/i.exec(clean)
  if (!parts || !/\d/.test(parts[1])) calcError('CALC_EXPRESSION_INVALID')
  const shift = Number(parts[2] ?? 0), [whole, decimals = ''] = parts[1].split('.')
  if (!Number.isSafeInteger(shift) || Math.abs(shift) > DIGITS) calcError('CALC_OVERFLOW')
  const digits = (whole || '0') + decimals, scale = decimals.length - shift
  if (digits.length + Math.max(-scale, 0) > DIGITS || scale > DIGITS) calcError('CALC_OVERFLOW')
  return scale < 0 ? fraction(BigInt(digits) * 10n ** BigInt(-scale)) : fraction(BigInt(digits), 10n ** BigInt(scale))
}
function lex(expression) {
  const result = [], matcher = /\s*(0x[0-9a-f]+(?:_[0-9a-f]+)*|0b[01]+(?:_[01]+)*|0o[0-7]+(?:_[0-7]+)*|(?:\d+(?:_\d+)*(?:\.\d*(?:_\d+)*)?|\.\d+(?:_\d+)*)(?:e[+-]?\d+)?|[a-z]+|\*\*|[+*/%^(),-])/iy
  let position = 0
  while (position < expression.length) {
    if (!expression.slice(position).trim()) break
    matcher.lastIndex = position
    const match = matcher.exec(expression)
    if (!match) calcError('CALC_EXPRESSION_INVALID')
    result.push(match[1].toLowerCase()); position = matcher.lastIndex
    if (result.length > 2048) calcError('CALC_COMPLEXITY_LIMIT')
  }
  if (!result.length) calcError('CALC_EXPRESSION_INVALID')
  return result
}
function invoke(name, values) {
  const unary = ['abs', 'floor', 'ceil', 'round', 'trunc', 'fact']
  if (!unary.includes(name) && !['min', 'max', 'gcd', 'lcm'].includes(name)) calcError('CALC_FUNCTION_UNKNOWN')
  if (values.length < 1 || unary.includes(name) && values.length !== 1) calcError('CALC_ARGUMENT_COUNT')
  const a = values[0], integerPart = a.numerator / a.denominator, hasRemainder = a.numerator % a.denominator !== 0n
  switch (name) {
    case 'abs': return fraction(magnitude(a.numerator), a.denominator)
    case 'trunc': return fraction(integerPart)
    case 'floor': return fraction(integerPart - (a.numerator < 0n && hasRemainder ? 1n : 0n))
    case 'ceil': return fraction(integerPart + (a.numerator > 0n && hasRemainder ? 1n : 0n))
    case 'round': { const rounded = (2n * magnitude(a.numerator) + a.denominator) / (2n * a.denominator); return fraction(a.numerator < 0n ? -rounded : rounded) }
    case 'min': return values.reduce((best, v) => compare(v, best) < 0 ? v : best)
    case 'max': return values.reduce((best, v) => compare(v, best) > 0 ? v : best)
    case 'fact': {
      if (a.denominator !== 1n || a.numerator < 0n) calcError('CALC_INTEGER_REQUIRED')
      if (a.numerator > 1000n) calcError('CALC_OVERFLOW')
      let product = 1n; for (let n = 2n; n <= a.numerator; n++) product *= n
      return fraction(product)
    }
    default: {
      if (values.some(v => v.denominator !== 1n)) calcError('CALC_INTEGER_REQUIRED')
      const result = values.reduce((prior, v) => {
        const next = magnitude(v.numerator)
        if (name === 'gcd') return prior === 0n && next === 0n ? 0n : divisor(prior, next)
        return prior === 0n || next === 0n ? 0n : bounded(prior / divisor(prior, next) * next)
      }, name === 'gcd' ? 0n : 1n)
      return fraction(result)
    }
  }
}

/** Closed arithmetic grammar. No names, properties or code outside this grammar run. */
export function evaluateExpression(expression) {
  if (typeof expression !== 'string' || !expression.trim() || expression.length > 4096) calcError('CALC_INPUT_INVALID')
  const tokens = lex(expression)
  let cursor = 0, depth = 0
  const accept = token => tokens[cursor] === token ? (++cursor, true) : false
  const demand = token => { if (!accept(token)) calcError('CALC_EXPRESSION_INVALID') }
  function nested(fn) { if (++depth > 96) calcError('CALC_COMPLEXITY_LIMIT'); try { return fn() } finally { depth-- } }
  function atom() {
    const token = tokens[cursor++]
    if (token === undefined) calcError('CALC_EXPRESSION_INVALID')
    if (/^(?:[0-9]|\.)/.test(token)) return numericLiteral(token)
    if (token === '(') { const value = nested(sum); demand(')'); return value }
    if (/^[a-z]+$/.test(token)) {
      demand('(')
      const values = []
      if (!accept(')')) {
        do { values.push(nested(sum)); if (values.length > 64) calcError('CALC_COMPLEXITY_LIMIT') } while (accept(','))
        demand(')')
      }
      return invoke(token, values)
    }
    calcError('CALC_EXPRESSION_INVALID')
  }
  function signed() {
    if (accept('+')) return nested(signed)
    if (accept('-')) { const value = nested(signed); return fraction(-value.numerator, value.denominator) }
    const left = atom()
    return accept('^') || accept('**') ? power(left, nested(signed)) : left
  }
  function product() {
    let value = signed()
    while (true) {
      if (accept('*')) value = times(value, signed())
      else if (accept('/')) value = divided(value, signed())
      else if (accept('%')) { const right = signed(), quotient = divided(value, right); value = minus(value, times(fraction(quotient.numerator / quotient.denominator), right)) }
      else return value
    }
  }
  function sum() { let value = product(); while (true) { if (accept('+')) value = plus(value, product()); else if (accept('-')) value = minus(value, product()); else return value } }
  const value = sum()
  if (cursor !== tokens.length) calcError('CALC_EXPRESSION_INVALID')
  return value
}
export function formatNumber(value, places = 20) {
  if (!Number.isInteger(places) || places < 0 || places > 1000) calcError('CALC_INPUT_INVALID')
  const { numerator, denominator } = value, scaled = magnitude(numerator) * 10n ** BigInt(places)
  let digits = scaled / denominator
  const remainder = scaled % denominator
  if (2n * remainder >= denominator) digits++
  const text = digits.toString().padStart(places + 1, '0'), decimalPart = places ? text.slice(-places).replace(/0+$/, '') : ''
  const decimal = (numerator < 0n && digits !== 0n ? '-' : '') + (places ? text.slice(0, -places) : text) + (decimalPart ? '.' + decimalPart : '')
  return { exact: denominator === 1n ? String(numerator) : `${numerator}/${denominator}`, decimal, ...(remainder ? { rounded: `to ${places} places` } : {}) }
}

const units = new Map()
function unitGroup(dimension, definitions) { for (const [names, factor] of definitions) for (const name of names.split('|')) units.set(name, { dimension, factor: evaluateExpression(factor) }) }
unitGroup('bytes', [['bit|bits', '1/8'], ['B|byte|bytes', '1']])
for (const [index, letter] of ['k', 'M', 'G', 'T', 'P', 'E'].entries()) {
  unitGroup('bytes', [[(index === 0 ? 'kB|KB' : letter + 'B'), `1000^${index + 1}`], [(index === 0 ? 'KiB' : letter + 'iB'), `1024^${index + 1}`], [(index === 0 ? 'kb|Kb|kbit' : `${letter}b|${letter}bit`), `1000^${index + 1}/8`]])
}
unitGroup('seconds', [['ns','1e-9'], ['us|µs','1e-6'], ['ms','0.001'], ['s|sec|second|seconds','1'], ['min|minute|minutes','60'], ['h|hr|hour|hours','3600'], ['d|day|days','86400'], ['wk|week|weeks','604800']])
unitGroup('metres', [['nm','1e-9'], ['um|µm','1e-6'], ['mm','0.001'], ['cm','0.01'], ['m','1'], ['km','1000'], ['in|inch','0.0254'], ['ft|foot|feet','0.3048'], ['yd','0.9144'], ['mi|mile','1609.344'], ['nmi','1852']])
unitGroup('css', [['px','1'], ['pt','4/3'], ['pc','16'], ['in-css','96']])
unitGroup('grams', [['mg','0.001'], ['g','1'], ['kg','1000'], ['t','1000000'], ['oz','28.349523125'], ['lb','453.59237']])
unitGroup('turns', [['deg','1/360'], ['turn','1'], ['grad','1/400']])
export function convertUnits(expression, from, to) {
  const value = evaluateExpression(expression), source = from.replace(/^°/, ''), target = to.replace(/^°/, '')
  if (['C', 'F', 'K'].includes(source) || ['C', 'F', 'K'].includes(target)) {
    if (!['C', 'F', 'K'].includes(source) || !['C', 'F', 'K'].includes(target)) calcError('CALC_UNIT_INVALID')
    const freezing = evaluateExpression('273.15'), offset = evaluateExpression('32'), ratio = evaluateExpression('5/9')
    const kelvin = source === 'K' ? value : plus(source === 'F' ? times(minus(value, offset), ratio) : value, freezing)
    return target === 'K' ? kelvin : target === 'C' ? minus(kelvin, freezing) : plus(divided(minus(kelvin, freezing), ratio), offset)
  }
  const a = units.get(from), b = units.get(to)
  if (!a || !b || a.dimension !== b.dimension) calcError('CALC_UNIT_INVALID')
  return divided(times(value, a.factor), b.factor)
}
