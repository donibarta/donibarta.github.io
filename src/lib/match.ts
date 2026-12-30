// Cocokkan nama campaign hasil baca (screenshot / teks) dengan nama campaign di sheet.
// Murni fungsi, tanpa DOM, supaya gampang diuji.

export interface MatchResult {
  name: string
  score: number // 0..1, 1 = sama persis
  exact: boolean
}

const CONNECTORS = new Set(['x', 'and', 'dan', 'vs', 'the', 'with', 'sama'])

export function normalizeName(s: string): string {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t && !CONNECTORS.has(t))
    .join(' ')
    .trim()
}

function diceCoeff(a: string, b: string): number {
  const ta = new Set(a.split(' ').filter(Boolean))
  const tb = new Set(b.split(' ').filter(Boolean))
  if (ta.size === 0 || tb.size === 0) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter++
  return (2 * inter) / (ta.size + tb.size)
}

export function scoreName(query: string, target: string): number {
  const a = normalizeName(query)
  const b = normalizeName(target)
  if (!a || !b) return 0
  if (a === b) return 1

  let score = diceCoeff(a, b) * 0.97
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  // Contoh: "genshin impact windah" ada di dalam "genshin impact windah basudara"
  if (shorter.length >= 4 && longer.includes(shorter)) {
    score = Math.max(score, 0.74 + 0.22 * (shorter.length / longer.length))
  }
  // Abaikan spasi: "dr doom" vs "DrDoom", "velixir 4kage" vs "Velixir 4 Kage"
  const ca = a.replace(/ /g, '')
  const cb = b.replace(/ /g, '')
  if (ca === cb) return 0.99
  if (ca.length >= 4 && cb.includes(ca)) {
    score = Math.max(score, 0.74 + 0.22 * (ca.length / cb.length))
  }
  return Math.max(0, Math.min(0.99, Math.round(score * 1000) / 1000))
}

export function matchCampaigns(query: string, names: string[], limit = 4, minScore = 0.3): MatchResult[] {
  const q = String(query ?? '').trim()
  if (!q) return []
  const nq = normalizeName(q)
  const out: MatchResult[] = []
  for (const name of names) {
    if (!name) continue
    const exact = name.trim() === q || (nq !== '' && normalizeName(name) === nq)
    const score = exact ? 1 : scoreName(q, name)
    if (exact || score >= minScore) out.push({ name, score, exact })
  }
  out.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name))
  return out.slice(0, limit)
}

/**
 * Pilih otomatis kalau yakin: namanya sama persis, satu-satunya lanjutan dari nama seri,
 * atau skornya tinggi dan jauh di atas kandidat lain. Kalau ada beberapa nama seri
 * (mis. "Windah Basudara" + "- Week 1", "- Week 2"), biar Doni yang pilih.
 */
export function autoPickCampaign(guess: string, names: string[]): string {
  const g = normalizeName(guess)
  if (!g) return ''
  const exact = names.filter((n) => normalizeName(n) === g)
  if (exact.length === 1) return exact[0]
  const prefix = names.filter((n) => normalizeName(n).startsWith(`${g} `))
  if (prefix.length === 1) return prefix[0]
  if (prefix.length > 1) return ''
  const m = matchCampaigns(guess, names, 3)
  if (m.length === 0) return ''
  if (m[0].score >= 0.86 && (!m[1] || m[0].score - m[1].score >= 0.06)) return m[0].name
  return ''
}
