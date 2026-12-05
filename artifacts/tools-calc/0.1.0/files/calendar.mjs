import { calcError } from './arithmetic.mjs'
const DAY = 86400000
const formatters = new Map()
function instant(value) { if (!Number.isSafeInteger(value) || Math.abs(value) > 8640000000000000) calcError('CALC_DATE_RANGE'); return value }
function utc(parts) {
  const date = new Date(0)
  date.setUTCFullYear(parts[0], parts[1] - 1, parts[2]); date.setUTCHours(parts[3] ?? 0, parts[4] ?? 0, parts[5] ?? 0, parts[6] ?? 0)
  return instant(date.getTime())
}
function utcParts(ms) { const d = new Date(instant(ms)); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()] }
function formatter(zone) {
  if (!formatters.has(zone)) {
    let value
    try { value = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch { calcError('CALC_TIMEZONE_INVALID') }
    if (formatters.size >= 32) formatters.delete(formatters.keys().next().value)
    formatters.set(zone, value)
  }
  return formatters.get(zone)
}
function localParts(ms, zone) {
  if (!zone || zone === 'UTC') return utcParts(ms)
  const values = Object.fromEntries(formatter(zone).formatToParts(new Date(instant(ms))).map(item => [item.type, item.value]))
  return [Number(values.year), Number(values.month), Number(values.day), Number(values.hour), Number(values.minute), Number(values.second), ((ms % 1000) + 1000) % 1000]
}
function zoneOffset(ms, zone) { return zone && zone !== 'UTC' ? utc(localParts(ms, zone)) - ms : 0 }
function fromWall(parts, zone) {
  const guess = utc(parts)
  if (!zone || zone === 'UTC') return guess
  // Resolve from observed offsets, then round-trip every field. Ambiguous or
  // missing wall times must be made explicit by the caller using an ISO offset.
  const offsets = new Set([-DAY, 0, DAY].map(delta => zoneOffset(instant(guess + delta), zone)))
  const matches = [...offsets].map(offset => guess - offset).filter(ms => localParts(ms, zone).every((value, index) => value === parts[index]))
  if (matches.length === 0) calcError('CALC_DATE_NONEXISTENT')
  if (matches.length > 1) calcError('CALC_DATE_AMBIGUOUS')
  return instant(matches[0])
}
function parseInstant(value, zone, now) {
  if (value === undefined || value.trim().toLowerCase() === 'now') return instant(now)
  const text = value.trim()
  if (/^-?\d+(?:\.\d+)?$/.test(text)) { const n = Number(text); return instant(Math.round(Math.abs(n) < 1e11 ? n * 1000 : n)) }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(text)
  if (!match) calcError('CALC_DATE_INVALID')
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0), Number(((match[7] ?? '') + '000').slice(0, 3))]
  const wall = utc(parts)
  if (!utcParts(wall).every((v, i) => v === parts[i])) calcError('CALC_DATE_INVALID')
  if (!match[8]) return fromWall(parts, zone)
  if (match[8].toUpperCase() === 'Z') return wall
  const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(match[8]), hours = Number(offset[2]), minutes = Number(offset[3])
  if (hours > 23 || minutes > 59) calcError('CALC_DATE_INVALID')
  return instant(wall - (offset[1] === '-' ? -1 : 1) * (hours * 60 + minutes) * 60000)
}
const durationNames = new Map([
  ['y','years'], ['yr','years'], ['year','years'], ['years','years'], ['mo','months'], ['month','months'], ['months','months'],
  ['w','weeks'], ['wk','weeks'], ['week','weeks'], ['weeks','weeks'], ['d','days'], ['day','days'], ['days','days'],
  ['h','hours'], ['hr','hours'], ['hour','hours'], ['hours','hours'], ['m','minutes'], ['min','minutes'], ['minute','minutes'], ['minutes','minutes'],
  ['s','seconds'], ['sec','seconds'], ['second','seconds'], ['seconds','seconds'], ['ms','milliseconds'],
])
function duration(text) {
  const result = { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0, milliseconds: 0 }
  const source = text.trim(), sign = source.startsWith('-') ? -1 : 1
  const iso = /^[+-]?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(source)
  if (iso) {
    if (!iso.slice(1).some(Boolean) || /T$/i.test(source)) calcError('CALC_DURATION_INVALID')
    const names = ['years','months','weeks','days','hours','minutes','seconds']
    names.forEach((name, index) => { result[name] = sign * Number(iso[index + 1] ?? 0) })
  } else {
    const body = source.replace(/^[+-]/, ''), pattern = /\s*(\d+(?:\.\d+)?)\s*([a-z]+)\s*(?:,\s*)?/iy
    let cursor = 0
    while (cursor < body.length) {
      pattern.lastIndex = cursor
      const part = pattern.exec(body)
      if (!part || !durationNames.has(part[2].toLowerCase())) calcError('CALC_DURATION_INVALID')
      result[durationNames.get(part[2].toLowerCase())] += sign * Number(part[1]); cursor = pattern.lastIndex
    }
    if (!body) calcError('CALC_DURATION_INVALID')
  }
  if (Object.values(result).some(value => !Number.isFinite(value) || Math.abs(value) > 1000000000) || !Number.isInteger(result.years) || !Number.isInteger(result.months)) calcError('CALC_DURATION_INVALID')
  return result
}
function addCalendar(ms, amount, zone) {
  const p = localParts(ms, zone), index = p[0] * 12 + p[1] - 1 + amount.years * 12 + amount.months
  const year = Math.floor(index / 12), month = ((index % 12) + 12) % 12 + 1
  const lastDay = new Date(utc([year, month + 1, 0])).getUTCDate()
  const days = amount.weeks * 7 + amount.days, wholeDays = Math.trunc(days)
  const normalized = utcParts(utc([year, month, Math.min(p[2], lastDay) + wholeDays, ...p.slice(3)]))
  const calendarTime = fromWall(normalized, zone)
  const elapsed = Math.round((days - wholeDays) * DAY + amount.hours * 3600000 + amount.minutes * 60000 + amount.seconds * 1000 + amount.milliseconds)
  return instant(calendarTime + elapsed)
}
const pad = (value, size = 2) => String(value).padStart(size, '0')
function describeInstant(ms, zone) {
  const p = localParts(ms, zone), localMidnight = utc(p.slice(0, 3)), date = new Date(localMidnight)
  const thursday = localMidnight + (3 - (date.getUTCDay() + 6) % 7) * DAY, weekYear = new Date(thursday).getUTCFullYear()
  const week = Math.floor((thursday - utc([weekYear, 1, 1])) / (7 * DAY)) + 1
  const result = { iso: new Date(ms).toISOString(), weekday: ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][date.getUTCDay()], unix: Math.floor(ms / 1000), unixMs: ms, dayOfYear: Math.round((localMidnight - utc([p[0], 1, 1])) / DAY) + 1, isoWeek: `${pad(weekYear, 4)}-W${pad(week)}` }
  if (zone) {
    const offset = zoneOffset(ms, zone) / 60000, positive = Math.abs(offset)
    result.local = `${pad(p[0], 4)}-${pad(p[1])}-${pad(p[2])}T${pad(p[3])}:${pad(p[4])}:${pad(p[5])}${p[6] ? '.' + pad(p[6], 3) : ''}${offset < 0 ? '-' : '+'}${pad(Math.floor(positive / 60))}:${pad(Math.floor(positive % 60))}`
    result.timeZone = zone
  }
  return result
}
function interval(start, end, zone) {
  const direction = end < start ? -1 : 1, low = Math.min(start, end), high = Math.max(start, end), a = localParts(low, zone), b = localParts(high, zone)
  let months = (b[0] - a[0]) * 12 + b[1] - a[1]
  const amount = { years: 0, months, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0, milliseconds: 0 }
  while (months > 0 && addCalendar(low, { ...amount, months }, zone) > high) months--
  let at = addCalendar(low, { ...amount, months }, zone), days = 0
  while (days < 32) {
    const next = addCalendar(at, { ...amount, months: 0, days: 1 }, zone)
    if (next > high) break
    at = next; days++
  }
  if (days >= 32) calcError('CALC_DATE_RANGE')
  let rest = high - at
  const pieces = []
  if (Math.floor(months / 12)) pieces.push(`${Math.floor(months / 12)}y`)
  if (months % 12) pieces.push(`${months % 12}mo`)
  if (days) pieces.push(`${days}d`)
  for (const [unit, scale] of [['h',3600000],['m',60000],['s',1000],['ms',1]]) { const n = Math.floor(rest / scale); rest %= scale; if (n) pieces.push(`${n}${unit}`) }
  const elapsed = end - start
  return { calendar: (direction < 0 ? '-' : '') + (pieces.join(' ') || '0s'), days: elapsed / DAY, hours: elapsed / 3600000, minutes: elapsed / 60000, seconds: elapsed / 1000, ms: elapsed }
}
export function calculateDate(input, clock = () => Date.now()) {
  const zone = input.timeZone?.trim() ?? ''
  if (zone) formatter(zone)
  const now = instant(clock())
  let ms = parseInstant(input.date, zone, now)
  if (input.add !== undefined) ms = addCalendar(ms, duration(input.add), zone)
  const output = describeInstant(ms, zone)
  if (input.to !== undefined) { const target = parseInstant(input.to, zone, now); output.to = describeInstant(target, zone); output.between = interval(ms, target, zone) }
  return output
}
