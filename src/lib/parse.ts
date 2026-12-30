// Parser untuk spreadsheet "MotionKlip Submit".
// Semua fungsi di sini murni (tidak menyentuh jaringan / DOM) supaya gampang diuji.
//
// Aturan hitung (sesuai kesepakatan dengan Doni):
// - 1 baris sheet = 1 kiriman dari 1 orang. Satu kiriman bisa berisi 1 link atau lebih.
// - Tiap link punya jumlah views sendiri (angka dalam kurung setelah link).
// - Total views satu campaign = jumlah views semua link dari kiriman yang TIDAK ditolak.
// - Status DITOLAK tidak dihitung; status lain (APPROVE, SEDANG DITINJAU, SUDAH MASUK LIST PO, kosong) dihitung.
// - BATAS MAKS CLAIM (permintaan Doni, 30 Des 2026): kalau maks claim campaign diketahui,
//   tiap link dihitung paling besar sebesar maks claim. Contoh: maks claim 300.000 views,
//   link dengan 400.000 views dihitung 300.000 views. Kalau maks claim belum diketahui,
//   views dihitung apa adanya. Karena itu views per link disimpan (LinkBag) dan batasnya
//   diterapkan saat ditampilkan, supaya bisa dihitung ulang tiap info campaign berubah.
// - Potensi anggaran = total views (tidak ditolak, setelah batas maks claim) ÷ 1.000 × CPM.

export type StatusKey = 'APPROVE' | 'SEDANG DITINJAU' | 'DITOLAK' | 'SUDAH MASUK LIST PO' | 'LAINNYA'

export interface SubmitLink {
  url: string
  views: number
}

export interface Campaign {
  name: string
  rows: number // jumlah baris submit (kiriman)
  people: number // submitter unik (nama Discord)
  approve: number
  review: number
  reject: number
  listpo: number
  other: number
  links: number // total link video (satu kiriman bisa lebih dari satu link)
  viewsAll: number // semua status, termasuk ditolak
  viewsApprove: number
  viewsReview: number
  viewsListPo: number
  viewsOther: number
  viewsRejected: number // views dari kiriman berstatus DITOLAK
  viewsKept: number // views yang dihitung = semua kecuali ditolak
  sisaPct: number | null
  lastRow: number // nomor baris sheet paling besar = aktivitas paling baru
}

export const STATUS_ORDER: StatusKey[] = [
  'APPROVE',
  'SUDAH MASUK LIST PO',
  'SEDANG DITINJAU',
  'LAINNYA',
  'DITOLAK',
]

export const STATUS_LABEL: Record<StatusKey, string> = {
  APPROVE: 'APPROVE',
  'SEDANG DITINJAU': 'Sedang ditinjau',
  DITOLAK: 'Ditolak',
  'SUDAH MASUK LIST PO': 'Sudah masuk list PO',
  LAINNYA: 'Tanpa status',
}

export const SNAPSHOT_VERSION = 3
export const CACHE_VERSION = 3

// ---------- views per link (buat batas maks claim) ----------
// Urutan ember: 0 APPROVE, 1 SUDAH MASUK LIST PO, 2 SEDANG DITINJAU, 3 LAINNYA, 4 DITOLAK.
export type LinkBag = number[][]

export function emptyBag(): LinkBag {
  return [[], [], [], [], []]
}

function bagIndex(status: StatusKey): number {
  if (status === 'APPROVE') return 0
  if (status === 'SUDAH MASUK LIST PO') return 1
  if (status === 'SEDANG DITINJAU') return 2
  if (status === 'DITOLAK') return 4
  return 3
}

export interface CapSum {
  sum: number // jumlah views setelah dibatasi
  trimmed: number // views yang dipotong karena lewat batas
  hit: number // jumlah link yang kena batas
}

/** Jumlahkan views dengan aturan tiap link maksimal `cap` views (cap null = apa adanya). */
export function capViews(views: number[] | undefined, cap: number | null): CapSum {
  const out: CapSum = { sum: 0, trimmed: 0, hit: 0 }
  if (!views) return out
  for (const v of views) {
    if (cap !== null && v > cap) {
      out.sum += cap
      out.trimmed += v - cap
      out.hit += 1
    } else {
      out.sum += v
    }
  }
  return out
}

/** Terapkan batas maks claim ke satu campaign: tiap link dihitung min(views link, maks claim). */
export function applyCap(c: Campaign, cap: number | null, bag: LinkBag | undefined): Campaign {
  if (cap === null || !bag) return c
  const a = capViews(bag[0], cap)
  const l = capViews(bag[1], cap)
  const t = capViews(bag[2], cap)
  const o = capViews(bag[3], cap)
  const r = capViews(bag[4], cap)
  const kept = a.sum + l.sum + t.sum + o.sum
  return {
    ...c,
    viewsApprove: a.sum,
    viewsListPo: l.sum,
    viewsReview: t.sum,
    viewsOther: o.sum,
    viewsRejected: r.sum,
    viewsAll: kept + r.sum,
    viewsKept: kept,
  }
}

/** Total views yang dihitung (bukan ditolak) setelah batas maks claim + berapa yang dipotong. */
export function capTotals(bag: LinkBag | undefined, cap: number | null): CapSum {
  const out: CapSum = { sum: 0, trimmed: 0, hit: 0 }
  if (!bag || cap === null) return out
  for (let i = 0; i < 4; i++) {
    const x = capViews(bag[i], cap)
    out.sum += x.sum
    out.trimmed += x.trimmed
    out.hit += x.hit
  }
  return out
}

// ---------- CSV ----------

export function parseCSV(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  const n = text.length
  if (n > 0 && text.charCodeAt(0) === 0xfeff) i = 1
  for (; i < n; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n && text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch === '\r') {
      // abaikan; newline diurus oleh \n
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

// ---------- Angka views ----------

// Baca angka views dalam kurung, mis. "299.000", "2,3jt", "33,6k", "12.5K", "1.234.567".
export function parseViewsToken(raw: string): number {
  let t = String(raw ?? '').replace(/\u00a0/g, ' ').toLowerCase().trim()
  if (!t) return 0
  t = t.replace(/views?/g, '').replace(/\+/g, '').replace(/\s+/g, '')
  if (!/\d/.test(t)) return 0
  const m = /^([\d.,]+?)(k|rb|ribu|jt|juta|m)?$/.exec(t)
  if (!m) return 0
  const num = m[1]
  const suf = m[2]
  if (suf) {
    const mult = suf === 'k' || suf === 'rb' || suf === 'ribu' ? 1000 : 1000000
    let v: number
    if (/^\d+[.,]\d+$/.test(num)) v = parseFloat(num.replace(',', '.'))
    else v = parseFloat(num.replace(/[.,]/g, ''))
    if (!Number.isFinite(v)) return 0
    return Math.round(v * mult)
  }
  const s = num.replace(/^[.,]+/, '').replace(/[.,]+$/, '')
  if (!s) return 0
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return parseInt(s.replace(/\./g, ''), 10)
  if (/^\d{1,3}(,\d{3})+$/.test(s)) return parseInt(s.replace(/,/g, ''), 10)
  if (/^\d+[.,]\d{1,2}$/.test(s)) return Math.round(parseFloat(s.replace(',', '.')))
  const digits = s.replace(/[^\d]/g, '')
  return digits ? parseInt(digits, 10) : 0
}

// Ambil semua link + angka views dari sel "LINK VIDEO".
// Angka dalam kurung dipasangkan ke link terdekat sebelumnya.
export function parseLinksCell(cell: string): { links: SubmitLink[]; extraViews: number } {
  const links: SubmitLink[] = []
  let extra = 0
  if (!cell) return { links, extraViews: 0 }
  const re = /https?:\/\/[^\s()]+|\(([^()]*)\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(cell)) !== null) {
    if (m[1] !== undefined) {
      const v = parseViewsToken(m[1])
      if (links.length > 0) links[links.length - 1].views += v
      else extra += v
    } else {
      const url = m[0].replace(/[),.;]+$/, '')
      links.push({ url, views: 0 })
    }
  }
  return { links, extraViews: extra }
}

// ---------- Baris laporan ----------

export function normalizeStatus(raw: string): StatusKey {
  const s = String(raw ?? '').toUpperCase().replace(/\s+/g, ' ').trim()
  if (!s) return 'LAINNYA'
  if (s.includes('APPROVE')) return 'APPROVE'
  if (s.includes('LIST PO')) return 'SUDAH MASUK LIST PO'
  // semua yang jelas ditolak: DITOLAK, DI TOLAK, REJECT, REJECTED, DECLINED
  if (/TOLAK|REJECT|DECLIN|DIBATALKAN/.test(s)) return 'DITOLAK'
  if (s.includes('TINJAU') || s.includes('REVIEW') || s.includes('PENDING')) return 'SEDANG DITINJAU'
  return 'LAINNYA'
}

export function cleanCampaign(raw: string): string {
  const lines = String(raw ?? '')
    .split(/\r?\n/)
    .map((s) => s.replace(/\u00a0/g, ' ').trim())
    .filter(Boolean)
  if (lines.length === 0) return ''
  return lines[0].replace(/\s+/g, ' ')
}

function cleanText(raw: string): string {
  return String(raw ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

function personKey(name: string): string {
  return cleanText(name).toLowerCase()
}

interface Bucket {
  campaign: Campaign
  people: Set<string>
  bag: LinkBag // views tiap link per ember status (buat batas maks claim)
}

function emptyCampaign(name: string): Campaign {
  return {
    name,
    rows: 0,
    people: 0,
    approve: 0,
    review: 0,
    reject: 0,
    listpo: 0,
    other: 0,
    links: 0,
    viewsAll: 0,
    viewsApprove: 0,
    viewsReview: 0,
    viewsListPo: 0,
    viewsOther: 0,
    viewsRejected: 0,
    viewsKept: 0,
    sisaPct: null,
    lastRow: 0,
  }
}


/** Satu baris submit yang sudah dinormalisasi (belum dijumlahkan). */
export interface RawRow {
  discord: string
  campaign: string
  linkCell: string
  status: string
  idx: number // nomor urut baris di sheet; makin besar = makin baru
}

// layout penuh (kolom A..J):
// "clipper": C=Row, D=Nama Discord, E=Campaign, F=Nama akun, G=Link, H=Status, I=Keterangan
// "ugc":     C=No,  D=Nama Discord, E=Nama akun,  F=Link, G=Campaign, H=Status, I=Keterangan
export function fullRows(text: string, layout: 'clipper' | 'ugc'): RawRow[] {
  const rows = parseCSV(text)
  const isUgc = layout === 'ugc'
  const out: RawRow[] = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (!r || r.length < 8) continue
    const rowNoRaw = cleanText(r[2] ?? '')
    if (!/^\d+$/.test(rowNoRaw)) continue
    const name = cleanCampaign(isUgc ? r[6] ?? '' : r[4] ?? '')
    if (!name) continue // baris belum punya nama campaign: belum dihitung
    out.push({
      discord: cleanText(r[3] ?? ''), // kolom D = nama Discord, di CLIPPER maupun UGC
      campaign: name,
      linkCell: isUgc ? r[5] ?? '' : r[6] ?? '',
      status: r[7] ?? '',
      idx: parseInt(rowNoRaw, 10),
    })
  }
  return out
}

// Hasil query gviz "select D,E,G,H" (CLIPPER) / "select D,G,F,H" (UGC):
// 4 kolom [Nama Discord, Campaign, Link, Status], tanpa nomor baris.
// `base` = offset baris gviz supaya urutan baris tetap sebanding dengan sheet.
export function slimRows(text: string, base: number): RawRow[] {
  const rows = parseCSV(text)
  const out: RawRow[] = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (!r || r.length < 4) continue
    const name = cleanCampaign(r[1] ?? '')
    if (!name || name.toLowerCase() === 'campaign') continue // baris kosong / judul kolom
    out.push({
      discord: cleanText(r[0] ?? ''),
      campaign: name,
      linkCell: r[2] ?? '',
      status: r[3] ?? '',
      idx: base + i + 1,
    })
  }
  return out
}

/** Jumlah record CSV mentah (termasuk baris kosong) dari hasil gviz. */
export function countCsvRecords(text: string): number {
  return parseCSV(text).length
}

/** Penghitung bertahap: baris bisa diberi makan per potongan tanpa disimpan semua di memori. */
export interface ReportAcc {
  add(rr: RawRow): void
  finish(): Campaign[]
  /** Views tiap link per campaign, per ember status (buat hitung ulang batas maks claim). */
  bags(): Record<string, LinkBag>
}

export function createReportAcc(): ReportAcc {
  const map = new Map<string, Bucket>()
  return {
    add(rr) {
      if (!rr || !rr.campaign) return
    const name = rr.campaign
    const { links, extraViews } = parseLinksCell(rr.linkCell)
    let views = extraViews
    for (const l of links) views += l.views
    const status = normalizeStatus(rr.status)

    let bucket = map.get(name)
    if (!bucket) {
      bucket = { campaign: emptyCampaign(name), people: new Set<string>(), bag: emptyBag() }
      map.set(name, bucket)
    }
    const c = bucket.campaign
    c.rows += 1
    c.links += links.length
    c.viewsAll += views
    // simpan views tiap link (yang > 0 aja) buat batas maks claim
    const bagArr = bucket.bag[bagIndex(status)]
    for (const l of links) if (l.views > 0) bagArr.push(l.views)
    if (extraViews > 0) bagArr.push(extraViews)
    if (rr.idx > c.lastRow) c.lastRow = rr.idx
    if (status === 'APPROVE') {
      c.approve += 1
      c.viewsApprove += views
    } else if (status === 'SEDANG DITINJAU') {
      c.review += 1
      c.viewsReview += views
    } else if (status === 'DITOLAK') {
      c.reject += 1
      c.viewsRejected += views
    } else if (status === 'SUDAH MASUK LIST PO') {
      c.listpo += 1
      c.viewsListPo += views
    } else {
      c.other += 1
      c.viewsOther += views
    }
      const pk = personKey(rr.discord)
      if (pk) bucket.people.add(pk)
    },
    finish() {
      const out: Campaign[] = []
      for (const b of map.values()) {
        const c = b.campaign
        c.people = b.people.size
        c.viewsKept = c.viewsAll - c.viewsRejected
        out.push(c)
      }
      return out
    },
    bags() {
      const out: Record<string, LinkBag> = {}
      for (const [name, b] of map) out[name] = b.bag
      return out
    },
  }
}

export function reportFromRaw(list: RawRow[]): Campaign[] {
  const acc = createReportAcc()
  for (let i = 0; i < list.length; i++) acc.add(list[i])
  return acc.finish()
}

export function parseReport(text: string, layout: 'clipper' | 'ugc'): Campaign[] {
  return reportFromRaw(fullRows(text, layout))
}

// ---------- SISA BUDGET ----------

export function parseSisa(text: string): Map<string, number> {
  const rows = parseCSV(text)
  const out = new Map<string, number>()
  for (const r of rows) {
    if (!r || r.length < 5) continue
    const name = cleanCampaign(r[3] ?? '')
    const pctRaw = cleanText(r[4] ?? '')
    if (!name || name.toLowerCase() === 'campaign') continue
    if (!pctRaw.includes('%')) continue
    const v = parseFloat(pctRaw.replace('%', '').replace(',', '.').trim())
    if (Number.isFinite(v)) out.set(name.toLowerCase(), v)
  }
  return out
}

export function applySisa(campaigns: Campaign[], sisa: Map<string, number>): void {
  for (const c of campaigns) {
    const v = sisa.get(c.name.toLowerCase())
    c.sisaPct = v === undefined ? null : v
  }
}

// Urutan "terbaru": aktivitas submit paling akhir (nomor baris sheet terbesar) di atas.
export function sortByNewest(list: Campaign[]): Campaign[] {
  return [...list].sort((a, b) => b.lastRow - a.lastRow || b.rows - a.rows || a.name.localeCompare(b.name, 'id'))
}

// ---------- Ringkasan padat (cache localStorage / snapshot server) ----------

export const PACKED_LENGTH = 17

export type PackedCampaign = [
  string, // 0 nama
  number, // 1 rows (kiriman)
  number, // 2 people (submitter unik)
  number, // 3 approve
  number, // 4 review
  number, // 5 reject
  number, // 6 listpo
  number, // 7 other
  number, // 8 links
  number, // 9 viewsAll
  number, // 10 viewsApprove
  number, // 11 viewsReview
  number, // 12 viewsListPo
  number, // 13 viewsOther
  number, // 14 viewsRejected
  number | null, // 15 sisaPct
  number, // 16 lastRow
]

export function packCampaigns(list: Campaign[]): PackedCampaign[] {
  return list.map((c) => [
    c.name,
    c.rows,
    c.people,
    c.approve,
    c.review,
    c.reject,
    c.listpo,
    c.other,
    c.links,
    c.viewsAll,
    c.viewsApprove,
    c.viewsReview,
    c.viewsListPo,
    c.viewsOther,
    c.viewsRejected,
    c.sisaPct,
    c.lastRow,
  ])
}

export function unpackCampaigns(packed: unknown): Campaign[] {
  if (!Array.isArray(packed)) return []
  const out: Campaign[] = []
  for (const item of packed) {
    if (!Array.isArray(item) || item.length < PACKED_LENGTH) continue
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const name = typeof item[0] === 'string' ? item[0] : ''
    if (!name) continue
    const viewsAll = num(item[9])
    const viewsRejected = num(item[14])
    out.push({
      name,
      rows: num(item[1]),
      people: num(item[2]),
      approve: num(item[3]),
      review: num(item[4]),
      reject: num(item[5]),
      listpo: num(item[6]),
      other: num(item[7]),
      links: num(item[8]),
      viewsAll,
      viewsApprove: num(item[10]),
      viewsReview: num(item[11]),
      viewsListPo: num(item[12]),
      viewsOther: num(item[13]),
      viewsRejected,
      viewsKept: viewsAll - viewsRejected,
      sisaPct: typeof item[15] === 'number' && Number.isFinite(item[15]) ? item[15] : null,
      lastRow: num(item[16]),
    })
  }
  return out
}
