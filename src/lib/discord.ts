// Parser teks pengumuman Discord Motion Klip -> field info campaign.
// Dipakai di halaman "Kirim info campaign" (tempel teks) dan dialog "Info campaign".
// Hanya membaca teks yang ditempel/diketik; tidak mengirim apa pun ke Discord.

import type { CampaignMeta } from './meta'

export interface ParsedBlock {
  name: string | null // nama campaign kalau tertulis di teks
  meta: Partial<CampaignMeta>
  filled: string[]
  raw: string
}

export interface DiscordParseResult {
  meta: Partial<CampaignMeta>
  filled: string[]
}

type Label = keyof CampaignMeta | 'name'

const FIELD_LABEL: Record<string, string> = {
  cpm: 'CPM',
  tarif: 'Tarif',
  minClaim: 'Min claim',
  maxClaim: 'Maks claim',
  platform: 'Platform',
  kategori: 'Kategori',
  pembayaran: 'Pembayaran',
  deadline: 'Deadline',
  catatan: 'Catatan',
}

const PLATFORM_NAMES: Record<string, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  ig: 'Instagram',
  reels: 'Reels',
  youtube: 'YouTube',
  yt: 'YouTube',
  shorts: 'Shorts',
  facebook: 'Facebook',
  fb: 'Facebook',
  twitter: 'Twitter',
  threads: 'Threads',
  snapchat: 'Snapchat',
  shopee: 'Shopee',
}

/** "6.000" -> 6000, "500rb" -> 500000, "1,2 jt" -> 1200000 */
export function parseNum(raw: string): number | null {
  const s = raw.replace(/\u00a0/g, ' ')
  const m = s.match(/(\d[\d.,]*)\s*(rb|ribu|k|jt|juta|m)?\b/i)
  if (!m) return null
  let numStr = m[1]
  const suffix = (m[2] || '').toLowerCase()
  // "6.000" / "6,000" / "1.500.000" -> buang pemisah ribuan dulu
  if (/^\d{1,3}([.,]\d{3})+$/.test(numStr)) numStr = numStr.replace(/[.,]/g, '')
  else numStr = numStr.replace(',', '.')
  let n = Number(numStr)
  if (!Number.isFinite(n)) return null
  if (suffix === 'rb' || suffix === 'ribu' || suffix === 'k') n *= 1_000
  else if (suffix === 'jt' || suffix === 'juta') n *= 1_000_000
  else if (suffix === 'm') n *= 1_000_000
  return Math.round(n)
}

function cleanLine(line: string): string {
  return line
    .replace(/[*_`~]/g, '')
    .replace(/^[\s>•·●○▪▫\-–—│┃|┏┡└├╭╰]+/u, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "TikTok - Instagram - Youtube" -> "TikTok · Instagram · YouTube" */
export function normalizePlatform(raw: string): string {
  const v = raw
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,]+$/, '')
  if (!v) return v
  const parts = v
    .split(/\s*(?:,|\/|\||-|–|—|\+|&|\bdan\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) return v
  const mapped = parts.map((p) => PLATFORM_NAMES[p.toLowerCase()] ?? null)
  const known = mapped.filter((x) => x !== null).length
  if (known === 0) return v
  if (known < parts.length) return v // ada nama yang tidak dikenal: biarkan apa adanya
  return Array.from(new Set(mapped as string[])).join(' · ')
}

/** "Rp30.000 per 5.000 views" -> 6000 (Rp per 1.000 views). */
export function cpmFromTarif(tarif: string): number | null {
  const m = tarif.match(
    /rp\.?\s*([\d.,]+)\s*(rb|ribu|k|jt|juta)?[^\n]{0,40}?(?:per|\/|untuk)\s*([\d.,]+)\s*(rb|ribu|k|jt|juta)?\s*(?:views?|tayangan|penonton)/i,
  )
  if (!m) return null
  const rp = parseNum(m[1] + (m[2] ?? ''))
  const views = parseNum(m[3] + (m[4] ?? ''))
  if (!rp || !views || views <= 0) return null
  const cpm = Math.round((rp / views) * 1000)
  return cpm > 0 ? cpm : null
}

function classify(key: string): Label | null {
  const k = key
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!k) return null
  if (/(^|\s)cpm(\s|$)/.test(k)) return 'cpm'
  if (k.includes('kategori')) return 'kategori'
  if (k.includes('platform') || k.includes('media sosial')) return 'platform'
  if (k.includes('tarif') || k.includes('rate') || k.includes('harga') || k.includes('bayaran per')) return 'tarif'
  if (k.includes('deadline') || k.includes('batas waktu') || k.includes('tenggat') || k.includes('periode')) {
    return 'deadline'
  }
  if (k.includes('pembayaran') || k.includes('payment')) return 'pembayaran'
  if (k.includes('maks') || k.includes('max')) {
    if (k.includes('claim') || k.includes('klaim') || k.includes('view') || k.includes('tayangan')) return 'maxClaim'
  }
  if (k.includes('min')) {
    if (k.includes('payout') || k.includes('claim') || k.includes('klaim') || k.includes('view') || k.includes('tayangan')) {
      return 'minClaim'
    }
  }
  if (k.includes('catatan') || k.includes('syarat') || k.includes('ketentuan')) return 'catatan'
  if (k === 'nama campaign' || k === 'nama' || k === 'judul' || k === 'campaign' || k === 'campaign name') {
    return 'name'
  }
  return null
}

// Pisahkan "Label : nilai" atau "Label nilai" (tanpa titik dua).
function splitKV(line: string): { key: string; val: string } | null {
  const idx = line.search(/[:：]/)
  if (idx > 0) {
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (key && val) return { key, val }
    return null
  }
  const m = line.match(/^([^\d]{2,45}?)\s+(?=(?:rp\.?\s*)?\d[\d.,]*|tiktok|instagram|youtube|gopay|dana|ovo|shopeepay|qris)/i)
  if (m && m[1].trim()) {
    const val = line.slice(m[0].length).trim()
    if (val) return { key: m[1].trim(), val }
  }
  // tanpa titik dua dan nilainya bukan angka: "🎮 Kategori Gaming"
  const words = line.split(' ')
  for (let n = 1; n <= Math.min(4, words.length - 1); n++) {
    const key = words.slice(0, n).join(' ')
    if (classify(key)) return { key, val: words.slice(n).join(' ') }
  }
  return null
}

interface WorkingBlock {
  name: string | null
  meta: Partial<CampaignMeta>
  filled: string[]
  lines: string[]
}

function addFilled(b: WorkingBlock, label: string): void {
  if (!b.filled.includes(label)) b.filled.push(label)
}

function applyField(b: WorkingBlock, field: Label, rawVal: string): void {
  const v = rawVal.trim()
  if (!v || field === 'name') return
  if (field === 'cpm') {
    const n = parseNum(v)
    if (n !== null && n > 0) {
      b.meta.cpm = n
      addFilled(b, 'CPM')
    }
    return
  }
  if (field === 'minClaim' || field === 'maxClaim') {
    // "3 video per hari" bukan jumlah views: jangan dianggap min/maks views
    if (/video\b/i.test(v) && !/views?|tayangan|penonton/i.test(v)) return
    const n = parseNum(v)
    if (n !== null && n > 0) {
      b.meta[field] = n
      addFilled(b, FIELD_LABEL[field])
    }
    return
  }
  if (field === 'tarif') {
    b.meta.tarif = v.slice(0, 160)
    addFilled(b, 'Tarif')
    return
  }
  if (field === 'platform') {
    b.meta.platform = normalizePlatform(v).slice(0, 160)
    addFilled(b, 'Platform')
    return
  }
  if (field === 'kategori') {
    b.meta.kategori = v.slice(0, 80)
    addFilled(b, 'Kategori')
    return
  }
  if (field === 'pembayaran') {
    b.meta.pembayaran = v.slice(0, 120)
    addFilled(b, 'Pembayaran')
    return
  }
  if (field === 'deadline') {
    b.meta.deadline = v.slice(0, 60)
    addFilled(b, 'Deadline')
    return
  }
  if (field === 'catatan') {
    b.meta.catatan = v.slice(0, 240)
    addFilled(b, 'Catatan')
  }
}

/** Rapikan hasil baca (dari teks atau screenshot): normalisasi platform, hitung CPM dari tarif. */
export function finalizeMeta(meta: Partial<CampaignMeta>): Partial<CampaignMeta> {
  const out: Partial<CampaignMeta> = { ...meta }
  if (out.platform) out.platform = normalizePlatform(out.platform)
  if ((out.cpm === undefined || out.cpm === null) && out.tarif) {
    const c = cpmFromTarif(out.tarif)
    if (c !== null) out.cpm = c
  }
  return out
}

function applyFallbacks(b: WorkingBlock, text: string): void {
  if (b.meta.cpm === undefined) {
    const m = text.match(/cpm[^\d\n]{0,16}(\d[\d.,]*\s*(?:rb|ribu|k|jt|juta)?)/i)
    if (m) {
      const n = parseNum(m[1])
      if (n !== null && n > 0) {
        b.meta.cpm = n
        addFilled(b, 'CPM')
      }
    }
  }
  if (b.meta.tarif === undefined) {
    const m = text.match(/rp\.?\s*\d[\d.,]*[^\n]{0,36}?(?:per|\/)\s*\d[\d.,]*\s*(?:rb|ribu|k|jt|juta)?\s*(?:views?|tayangan|penonton)/i)
    if (m) {
      b.meta.tarif = m[0].trim().slice(0, 160)
      addFilled(b, 'Tarif')
    }
  }
  if (b.meta.minClaim === undefined) {
    const m = text.match(/(?:minimal|minimum|min\.?)[^\d\n]{0,40}(\d[\d.,]*\s*(?:rb|ribu|k|jt|juta)?)\s*(?:views?|tayangan)/i)
    if (m) {
      const n = parseNum(m[1])
      if (n !== null && n > 0) {
        b.meta.minClaim = n
        addFilled(b, 'Min claim')
      }
    }
  }
  if (b.meta.maxClaim === undefined) {
    const m = text.match(/(?:maksimal|maksimum|maks\.?|max\.?)[^\d\n]{0,40}(\d[\d.,]*\s*(?:rb|ribu|k|jt|juta)?)\s*(?:views?|tayangan)/i)
    if (m) {
      const n = parseNum(m[1])
      if (n !== null && n > 0) {
        b.meta.maxClaim = n
        addFilled(b, 'Maks claim')
      }
    }
  }
}

/**
 * Baca teks pengumuman (boleh lebih dari satu campaign digabung).
 * Blok baru dimulai kalau ada baris "Campaign : ..." atau label yang sama muncul lagi.
 */
export function parseAnnouncement(text: string): ParsedBlock[] {
  const src = (text || '').replace(/\r\n?/g, '\n')
  const blocks: WorkingBlock[] = []
  let cur: WorkingBlock | null = null

  const boundary = () => {
    if (cur && (cur.name || Object.keys(cur.meta).length > 0)) {
      blocks.push(cur)
      cur = null
    }
  }

  for (const rawLine of src.split('\n')) {
    const line = cleanLine(rawLine)
    if (!line) continue
    if (/^[-=_*~•·.]{3,}$/.test(line)) {
      boundary()
      continue
    }
    const kv = splitKV(line)
    if (!kv) {
      if (cur) cur.lines.push(line)
      continue
    }
    const label = classify(kv.key)
    if (!label) {
      if (cur) cur.lines.push(line)
      continue
    }
    if (label === 'name') {
      boundary()
      cur = { name: kv.val.slice(0, 140), meta: {}, filled: [], lines: [line] }
      continue
    }
    if (cur && (cur.meta as Record<string, unknown>)[label] !== undefined) boundary()
    if (!cur) cur = { name: null, meta: {}, filled: [], lines: [] }
    applyField(cur, label, kv.val)
    cur.lines.push(line)
  }
  boundary()

  if (blocks.length === 0) {
    const b: WorkingBlock = { name: null, meta: {}, filled: [], lines: [] }
    applyFallbacks(b, src)
    if (Object.keys(b.meta).length > 0) blocks.push(b)
  } else if (blocks.length === 1) {
    applyFallbacks(blocks[0], src)
  }

  return blocks.map((b) => {
    const hadCpm = b.meta.cpm !== undefined
    const meta = finalizeMeta(b.meta)
    const filled = [...b.filled]
    if (!hadCpm && meta.cpm !== undefined && !filled.includes('CPM (dihitung dari tarif)')) {
      filled.push('CPM (dihitung dari tarif)')
    }
    return { name: b.name, meta, filled, raw: b.lines.join('\n') }
  })
}

/** Versi ringkas untuk satu blok (dialog Info campaign). */
export function parseDiscordAnnouncement(text: string): DiscordParseResult {
  const first = parseAnnouncement(text)[0]
  return first ? { meta: first.meta, filled: first.filled } : { meta: {}, filled: [] }
}
