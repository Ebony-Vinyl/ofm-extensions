// MIT cookie-jar logic adapted from frozen MiMo index.mjs; see NOTICE.
export class Jar {
  constructor(clock = () => Date.now(), cookies = []) {
    this.clock = clock
    this.cookies = structuredClone(cookies)
  }
  put(c) {
    this.cookies = this.cookies.filter((o) => !(o.name === c.name && o.domain === c.domain && o.path === c.path))
    if (!c.gone) this.cookies.push(c)
  }
  seed(url, name, value) {
    this.put({ name, value, domain: new URL(url).hostname.toLowerCase(), hostOnly: false, path: "/", secure: false })
  }
  take(res, url) {
    const u = new URL(url)
    const lines = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []
    for (const line of lines) {
      const [pair, ...attrs] = line.split(";")
      const eq = pair.indexOf("=")
      if (eq <= 0) continue
      const c = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: u.hostname.toLowerCase(), hostOnly: true, secure: false }
      const dir = u.pathname.lastIndexOf("/")
      c.path = dir > 0 ? u.pathname.slice(0, dir) : "/"
      for (const a of attrs) {
        const i = a.indexOf("=")
        const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase()
        const v = i < 0 ? "" : a.slice(i + 1).trim()
        if (k === "domain" && v) {
          const d = v.replace(/^\./, "").toLowerCase()
          if (c.domain === d || c.domain.endsWith("." + d)) Object.assign(c, { domain: d, hostOnly: false })
        } else if (k === "path" && v.startsWith("/")) c.path = v
        else if (k === "secure") c.secure = true
        else if (k === "max-age" && Number(v) <= 0) c.gone = true
        else if (k === "expires" && Date.parse(v) <= this.clock()) c.gone = true
      }
      this.put(c)
    }
  }
  for(url) {
    const u = new URL(url)
    const host = u.hostname.toLowerCase()
    return this.cookies.filter((c) => {
      if (c.secure && u.protocol !== "https:") return false
      if (c.hostOnly ? host !== c.domain : host !== c.domain && !host.endsWith("." + c.domain)) return false
      return u.pathname === c.path || u.pathname.startsWith(c.path.endsWith("/") ? c.path : c.path + "/") || c.path === "/"
    })
  }
  header(url) {
    return this.for(url).map((c) => `${c.name}=${c.value}`).join("; ")
  }
}

