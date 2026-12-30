// Pemformatan angka & waktu (locale Indonesia).

const nf = new Intl.NumberFormat('id-ID')

function trim1(v: number): string {
  return v.toFixed(1).replace('.', ',').replace(/,0$/, '')
}

function trim2(v: number): string {
  return v.toFixed(2).replace('.', ',').replace(/,?0+$/, '')
}

export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return nf.format(Math.round(n))
}

// Views ringkas: 54,3 jt · 734 rb · 1,2 miliar
export function fmtViewsShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000_000) {
    const v = n / 1_000_000_000
    return `${v >= 100 ? Math.round(v) : trim1(v)} miliar`
  }
  if (n >= 999_500) {
    const v = n / 1_000_000
    return `${v >= 100 ? Math.round(v) : trim1(v)} jt`
  }
  if (n >= 10_000) {
    const v = n / 1_000
    if (v >= 999.5) return '1 jt'
    return `${Math.round(v)} rb`
  }
  return fmtInt(n)
}

// Rupiah penuh: Rp434.081.600
export function fmtRupiah(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const sign = n < 0 ? '-' : ''
  return `${sign}Rp${nf.format(Math.round(Math.abs(n)))}`
}

// Rupiah ringkas: Rp434,1 jt · Rp1,37 miliar · Rp150 rb
export function fmtRupiahShort(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const neg = n < 0
  const abs = Math.abs(n)
  let s: string
  if (abs >= 999_950_000) {
    const v = abs / 1_000_000_000
    s = `${v >= 100 ? Math.round(v) : trim2(v)} miliar`
  } else if (abs >= 999_950) {
    const v = abs / 1_000_000
    s = `${v >= 100 ? Math.round(v) : trim1(v)} jt`
  } else if (abs >= 100_000) {
    s = `${Math.round(abs / 1_000)} rb`
  } else {
    s = nf.format(Math.round(abs))
  }
  return `${neg ? '-' : ''}Rp${s}`
}

export function fmtPct(p: number): string {
  if (!Number.isFinite(p)) return '—'
  const s = Math.round(p * 100) / 100
  return s.toLocaleString('id-ID', { maximumFractionDigits: 2 })
}

// "07:05" waktu Asia/Jakarta
export function fmtClock(ts: number): string {
  try {
    const parts = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(ts))
    return parts.replace(/\./g, ':')
  } catch {
    try {
      return new Date(ts).toISOString().slice(11, 16)
    } catch {
      return '--:--'
    }
  }
}

function dayKey(ts: number): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ts))
  } catch {
    return ''
  }
}

// "07:05" kalau hari ini (WIB), selain itu "29 Des 07:05"
export function fmtStamp(ts: number): string {
  const clock = fmtClock(ts)
  try {
    if (dayKey(ts) === dayKey(Date.now())) return clock
    const d = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'short',
    }).format(new Date(ts))
    return `${d} ${clock}`
  } catch {
    return clock
  }
}

// Baca angka yang diketik user: "6.000", "Rp 6.000", "5.000 views" → 6000 / 5000.
// Kosong atau tidak masuk akal → null.
export function parseNumInput(raw: string): number | null {
  let t = String(raw ?? '')
    .toLowerCase()
    .replace(/rp/g, '')
    .replace(/views?/g, '')
    .replace(/\s+/g, '')
  if (!t) return null
  t = t.replace(/(rb|ribu|k)$/, '')
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '')
  else if (/^\d{1,3}(,\d{3})+$/.test(t)) t = t.replace(/,/g, '')
  else t = t.replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  const n = Number(t)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.round(n)
}

export function shortUrl(url: string): string {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./, '')
    const path = u.pathname && u.pathname !== '/' ? u.pathname : ''
    const s = host + path
    return s.length > 40 ? `${s.slice(0, 38)}…` : s
  } catch {
    return url.length > 42 ? `${url.slice(0, 40)}…` : url
  }
}
