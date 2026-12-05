// MIT reference schema checker adapted from connector-tools.mjs; see NOTICE.
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:undefined;
function check(schema, value, path, errs) {
  if (!obj(schema)) return
  if (schema.const !== undefined && value !== schema.const)
    errs.push(path + " must be " + JSON.stringify(schema.const))
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => same(e, value)))
    errs.push(path + " must be one of " + schema.enum.map((e) => JSON.stringify(e)).join(", "))
  const t = schema.type
  if (t === "string" && typeof value !== "string") errs.push(path + " must be a string")
  else if (t === "integer" && !Number.isInteger(value)) errs.push(path + " must be an integer")
  else if (t === "number" && (typeof value !== "number" || !Number.isFinite(value))) errs.push(path + " must be a number")
  else if (t === "boolean" && typeof value !== "boolean") errs.push(path + " must be a boolean")
  else if (t === "array" && !Array.isArray(value)) errs.push(path + " must be an array")
  else if (t === "object" && !obj(value)) errs.push(path + " must be an object")
  if (errs.length) return
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(path + " is shorter than " + schema.minLength)
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(path + " is longer than " + schema.maxLength)
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(path + " must be >= " + schema.minimum)
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(path + " must be <= " + schema.maximum)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(path + " needs at least " + schema.minItems + " item(s)")
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(path + " takes at most " + schema.maxItems + " item(s)")
    if (obj(schema.items)) value.forEach((v, i) => check(schema.items, v, path + "[" + i + "]", errs))
  }
  if (obj(value)) {
    const props = obj(schema.properties) ?? {}
    for (const key of schema.required ?? [])
      if (value[key] === undefined || value[key] === null) errs.push(path + "." + key + " is required")
    for (const [key, v] of Object.entries(value)) {
      if (Object.hasOwn(props, key)) check(props[key], v, path + "." + key, errs)
      else if (schema.additionalProperties === false) errs.push(path + "." + key + " is not an accepted argument")
      else if (obj(schema.additionalProperties)) check(schema.additionalProperties, v, path + "." + key, errs)
    }
  }
  for (const sub of schema.allOf ?? []) check(sub, value, path, errs)
  const iff = schema.if
  if (obj(iff) && (obj(schema.then) || obj(schema.else))) {
    const errsIf = []
    check(iff, value, path, errsIf)
    const branch = errsIf.length === 0 ? schema.then : schema.else
    if (obj(branch)) check(branch, value, path, errs)
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) {
    const ok = schema.anyOf.some((sub) => { const e = []; check(sub, value, path, e); return e.length === 0 })
    if (!ok) errs.push(path + " matches none of the accepted shapes")
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length) {
    const ok = schema.oneOf.filter((sub) => { const e = []; check(sub, value, path, e); return e.length === 0 }).length
    if (ok !== 1) errs.push(path + " must match exactly one of the accepted shapes")
  }
  if (obj(schema.not)) {
    const e = []
    check(schema.not, value, path, e)
    if (e.length === 0) errs.push(path + " uses a combination the tool refuses")
  }
}
const same = (a, b) => a === b || (obj(a) && obj(b) && JSON.stringify(a) === JSON.stringify(b))

// checked(schema, args) validates a tool call's own arguments (site and
// account already stripped) against its input_schema; a failure means the
// call never left, which for a priced generation is the point.
// against, when given, names the schema in the error, so a refusal says
// whose rule it was.
function checked(schema, args, against) {
  if (!obj(args)) throw new Error("tool arguments must be an object")
  const errs = []
  check(schema, args, "arguments", errs)
  if (errs.length) throw new Error("bad arguments: " + errs.join("; ") + (against ? " (checked against " + against + ")" : ""))
  return args
}


export function validateArguments(schema,value){try{return checked(schema,value)}catch{throw Object.assign(new Error('MINIMAX_TOOL_ARGUMENTS_INVALID'),{code:'MINIMAX_TOOL_ARGUMENTS_INVALID'})}}
