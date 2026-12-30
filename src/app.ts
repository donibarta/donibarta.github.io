// ============================================================================
//  Motion Klip Live — aplikasi PWA standalone (TypeScript vanilla, tanpa framework)
//  Data langsung dari Google Sheet "MotionKlip Submit" (cuma dibaca).
// ============================================================================
import seedJson from '../data/meta.json'
import {
  type Campaign,
  type PackedCampaign,
  type StatusKey,
  createReportAcc,
  slimRows,
  fullRows,
  countCsvRecords,
  parseSisa,
  applySisa,
  packCampaigns,
  unpackCampaigns,
  sortByNewest,
  applyCap,
  capViews,
  capTotals,
  type LinkBag,
  STATUS_LABEL,
  STATUS_ORDER,
} from './lib/parse'
import { fmtInt, fmtRupiah, fmtRupiahShort, fmtViewsShort, fmtStamp, fmtPct, parseNumInput } from './lib/format'
import { type CampaignMeta, metaFrom, emptyMeta } from './lib/meta'
import { createDetailAcc, type PersonRow, personStatusLabel, personStatusTone } from './lib/detail'
import { parseAnnouncement } from './lib/discord'
import { autoPickCampaign, matchCampaigns } from './lib/match'
import { recognizeScreenshot, OcrFail, type OcrProgress } from './lib/ocr'

// ---------- konfigurasi ----------

const SHEET_ID = '19B-rZS_wt71NF8z6ihnuVrS--V1qaC1ScCvqqw41yl0'
const TABS = { clipper: 'CLIPPER', ugc: 'UGC', sisa: 'SISA BUDGET' } as const
const CHUNK = 16000
const MAX_CHUNKS = 8
const SNAP_V = 2
const CACHE_KEY = 'mkl-cache-v1'
const META_KEY = 'mkl-meta-v1'
const HINT_KEY = 'mkl-install-hint-v1'
const MIN_REFRESH_GAP_MS = 45_000
const REOPEN_REFRESH_MS = 120_000
const PEOPLE_PREVIEW = 12

type TabKey = 'clipper' | 'ugc'
type SortKey = 'newest' | 'views' | 'people' | 'az'

// ---------- tipe ----------

interface Snapshot {
  v: number
  t: number
  clipper: PackedCampaign[]
  ugc: PackedCampaign[]
  det: Record<string, PersonRow[]>
  detU: Record<string, PersonRow[]>
  lv: Record<string, LinkBag> // views tiap link per campaign (buat batas maks claim)
  warn: string[]
}

interface Data {
  clipper: Campaign[]
  ugc: Campaign[]
  det: Record<string, PersonRow[]>
  detU: Record<string, PersonRow[]>
  lv: Record<string, LinkBag>
  warn: string[]
}

type Dialog = null | { kind: 'info' } | { kind: 'install' } | { kind: 'edit'; name: string }

const state = {
  data: null as Data | null,
  origin: null as 'live' | 'cache' | null,
  fetchedAt: 0,
  loading: false,
  progressText: '',
  error: null as string | null,
  tab: 'clipper' as TabKey,
  detail: null as string | null,
  kirim: false,
  q: '',
  sort: 'newest' as SortKey,
  cpmOnly: false,
  showAll: false,
  dialog: null as Dialog,
  installed: false,
  deferred: null as any,
  hintDismissed: false,
  toastTimer: 0,
}

// ---------- util kecil ----------

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

const ICON: Record<string, string> = {
  refresh:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  inbox:
    '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
}

function ic(name: string, size = 18): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] ?? ''}</svg>`
}

// ---------- info campaign (CPM / min / maks) ----------

let seedMeta: Record<string, CampaignMeta> = {}
let seedLower: Record<string, string> = {}
let ovMeta: Record<string, CampaignMeta> = {}

function buildSeed(): void {
  const src = (seedJson as unknown as { campaigns?: Record<string, Partial<CampaignMeta>> }).campaigns ?? {}
  for (const k of Object.keys(src)) {
    seedMeta[k] = metaFrom(src[k])
    seedLower[k.trim().toLowerCase()] = k
  }
}

function loadOverrides(): void {
  ovMeta = {}
  try {
    const raw = localStorage.getItem(META_KEY)
    const o = raw ? JSON.parse(raw) : null
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      for (const k of Object.keys(o)) ovMeta[k] = metaFrom(o[k])
    }
  } catch {
    ovMeta = {}
  }
}

function saveOverrides(): void {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(ovMeta))
  } catch {
    /* abaikan: memori penuh */
  }
}

function overrideKey(name: string): string | null {
  if (ovMeta[name]) return name
  const lk = name.trim().toLowerCase()
  for (const k of Object.keys(ovMeta)) if (k.trim().toLowerCase() === lk) return k
  return null
}

function metaFor(name: string): CampaignMeta | null {
  const ok = overrideKey(name)
  if (ok) return ovMeta[ok]
  if (seedMeta[name]) return seedMeta[name]
  const sk = seedLower[name.trim().toLowerCase()]
  return sk ? seedMeta[sk] : null
}

function hasOverride(name: string): boolean {
  return overrideKey(name) !== null
}

// CPM efektif: pakai cpm kalau ada; kalau nggak, hitung dari tarif paket (mis. Rp30.000 per 5.000 views → 6.000).
function tarifCpm(tarif: string | null | undefined): number | null {
  if (!tarif) return null
  const m = /rp\s*([\d.,]+)\s*(?:\/|per\s+)\s*([\d.,]+)\s*(?:views?|tayangan|v)\b/i.exec(tarif)
  if (!m) return null
  const a = parseNumInput(m[1])
  const b = parseNumInput(m[2])
  if (!a || !b) return null
  return Math.round(a / (b / 1000))
}

interface CpmInfo {
  cpm: number
  via: 'cpm' | 'tarif'
}

function cpmInfo(meta: CampaignMeta | null): CpmInfo | null {
  if (!meta) return null
  if (meta.cpm !== null) return { cpm: meta.cpm, via: 'cpm' }
  const t = tarifCpm(meta.tarif)
  if (t) return { cpm: t, via: 'tarif' }
  return null
}

function potensiOf(c: Campaign, meta: CampaignMeta | null): { amount: number; info: CpmInfo } | null {
  const info = cpmInfo(meta)
  if (!info) return null
  return { amount: (c.viewsKept / 1000) * info.cpm, info }
}

// ---------- batas maks claim per link ----------
// Kalau maks claim campaign diketahui, tiap link dihitung min(views link, maks claim).
// Contoh: maks claim 300.000 views, ada link 400.000 views → dihitung 300.000 views.
// Kalau maks claim belum diketahui, views dihitung apa adanya.

interface CapInfo {
  camp: Campaign
  cap: number | null
  trimmed: number // views yang dipotong dari link yang lewat batas
  hit: number // jumlah link yang kena batas
}

const capMemo = new WeakMap<Campaign, { cap: number; camp: Campaign; trimmed: number; hit: number }>()

function capInfo(c: Campaign): CapInfo {
  const bag = state.data?.lv?.[c.name]
  const meta = metaFor(c.name)
  const cap = meta && meta.maxClaim !== null ? meta.maxClaim : null
  if (cap === null || !bag) return { camp: c, cap, trimmed: 0, hit: 0 }
  const memo = capMemo.get(c)
  if (memo && memo.cap === cap) return { camp: memo.camp, cap, trimmed: memo.trimmed, hit: memo.hit }
  const camp = applyCap(c, cap, bag)
  const tot = capTotals(bag, cap)
  capMemo.set(c, { cap, camp, trimmed: tot.trimmed, hit: tot.hit })
  return { camp, cap, trimmed: tot.trimmed, hit: tot.hit }
}

// views satu orang setelah batas maks claim (dari simpanan views per link di PersonRow)
function personCap(p: PersonRow, cap: number | null): { kept: number; rejected: number; hit: number } {
  if (!Array.isArray(p[8])) return { kept: p[3], rejected: p[4], hit: 0 }
  const k = capViews(p[8], cap)
  const r = capViews(p[9], cap)
  return { kept: k.sum, rejected: r.sum, hit: k.hit }
}

// ---------- snapshot & cache ----------

function toData(s: Snapshot): Data {
  return {
    clipper: unpackCampaigns(s.clipper),
    ugc: unpackCampaigns(s.ugc),
    det: s.det && typeof s.det === 'object' ? s.det : {},
    detU: s.detU && typeof s.detU === 'object' ? s.detU : {},
    lv: s.lv && typeof s.lv === 'object' ? s.lv : {},
    warn: Array.isArray(s.warn) ? s.warn : [],
  }
}

function readCache(): Snapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const s = JSON.parse(raw)
    if (!s || s.v !== SNAP_V || !Array.isArray(s.clipper) || !Array.isArray(s.ugc) || !s.lv || typeof s.lv !== 'object') return null
    return s as Snapshot
  } catch {
    return null
  }
}

function saveCache(snap: Snapshot): void {
  // kalau penuh, simpan tanpa daftar submitter (masih berguna buat angka utama)
  const variants: Snapshot[] = [snap, { ...snap, det: {}, detU: {} }]
  for (const v of variants) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(v))
      return
    } catch {
      /* coba versi lebih kecil */
    }
  }
}

// ---------- ambil data langsung dari Google Sheet (gviz CSV) ----------

function gvizUrl(sheet: string, tq?: string): string {
  const base = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheet)}`
  return tq ? `${base}&headers=0&tq=${encodeURIComponent(tq)}` : base
}

function clipperUrl(offset: number): string {
  return gvizUrl(TABS.clipper, `select D,E,G,H limit ${CHUNK} offset ${offset}`)
}

async function fetchText(url: string, timeoutMs = 30000): Promise<string> {
  const ctl = new AbortController()
  const timer = window.setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: 'no-store', mode: 'cors', credentials: 'omit' })
    if (!res.ok) {
      throw new Error(res.status === 429 || res.status === 503 ? 'Google Sheet lagi nolak (terlalu sering diminta?)' : `Google Sheet jawab HTTP ${res.status}`)
    }
    const text = await res.text()
    if (/^\s*<(!doctype|html)/i.test(text) || /accounts\.google\.com/i.test(text.slice(0, 2000))) {
      throw new Error('sheet nggak bisa dibaca publik (mungkin aksesnya dibatasi)')
    }
    return text
  } finally {
    window.clearTimeout(timer)
  }
}

function errText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  if (/abort/i.test(m)) return 'koneksi kelamaan (timeout)'
  if (/Failed to fetch|NetworkError|Load failed|Network request failed/i.test(m)) return 'nggak ada koneksi ke Google Sheet'
  return m
}

async function fetchLive(): Promise<Snapshot> {
  const warn: string[] = []

  // UGC & SISA BUDGET jalan barengan sama potongan CLIPPER
  const ugcP = (async () => {
    try {
      const text = await fetchText(gvizUrl(TABS.ugc))
      const rows = fullRows(text, 'ugc')
      const acc = createReportAcc()
      const det = createDetailAcc()
      for (const r of rows) {
        acc.add(r)
        det.add(r)
      }
      return { list: acc.finish(), det: det.finish() }
    } catch (e) {
      warn.push(`Tab UGC belum bisa dibaca: ${errText(e)}.`)
      return null
    }
  })()
  const sisaP = (async () => {
    try {
      return parseSisa(await fetchText(gvizUrl(TABS.sisa)))
    } catch (e) {
      warn.push(`Tab SISA BUDGET belum bisa dibaca: ${errText(e)}.`)
      return null
    }
  })()

  const acc = createReportAcc()
  const det = createDetailAcc()
  let offset = 0
  let chunks = 0
  let truncated = false
  for (;;) {
    state.progressText = chunks === 0 ? 'menyambung ke sheet…' : `memuat ${fmtInt(offset)} baris…`
    updateStatusDom()
    const text = await fetchText(clipperUrl(offset))
    const recs = countCsvRecords(text)
    if (recs === 0) break
    const rows = slimRows(text, offset)
    for (const rr of rows) {
      acc.add(rr)
      det.add(rr)
    }
    chunks++
    offset += recs
    if (recs < CHUNK) break
    if (chunks >= MAX_CHUNKS) {
      truncated = true
      break
    }
  }

  const clipper = acc.finish()
  const lv = acc.bags()
  if (clipper.length === 0) throw new Error('sheet kebaca tapi datanya kosong')
  if (truncated) warn.push(`Data CLIPPER kepotong di ${fmtInt(offset)} baris (batas ${MAX_CHUNKS} potongan).`)
  const sisa = await sisaP
  if (sisa) applySisa(clipper, sisa)
  const ugcRes = await ugcP

  return {
    v: SNAP_V,
    t: Date.now(),
    clipper: packCampaigns(clipper),
    ugc: ugcRes ? packCampaigns(ugcRes.list) : [],
    det: det.finish(),
    detU: ugcRes ? ugcRes.det : {},
    lv,
    warn,
  }
}

// ---------- status muat / segarkan ----------

let lastAttempt = 0

async function refresh(manual: boolean): Promise<void> {
  if (state.loading) return
  state.loading = true
  state.error = null
  state.progressText = 'menyambung ke sheet…'
  lastAttempt = Date.now()
  renderHeader()
  updateStatusDom()
  try {
    const snap = await fetchLive()
    state.data = toData(snap)
    state.origin = 'live'
    state.fetchedAt = snap.t
    saveCache(snap)
    if (manual) toast('Data terbaru dari sheet udah masuk')
  } catch (e) {
    state.error = errText(e)
  } finally {
    state.loading = false
    state.progressText = ''
    renderAll()
  }
}

// ---------- elemen utama ----------

const root = () => document.getElementById('app') as HTMLElement
const overlayEl = () => document.getElementById('overlay') as HTMLElement | null

function mountChrome(): void {
  document.body.classList.remove('mkl-booting')
  root().innerHTML = `
    <header class="mkl-top">
      <div class="mkl-top-in">
        <a class="mkl-brand" href="#/clipper" aria-label="Motion Klip Live — ke daftar campaign">
          <img class="mkl-mark" src="./icons/icon-192.png" alt="" width="34" height="34">
          <span class="mkl-brand-txt"><b>Motion Klip <i>Live</i></b><small>Pantau campaign dari sheet</small></span>
        </a>
        <div class="mkl-actions" id="hdr-actions"></div>
      </div>
    </header>
    <main class="mk-main" id="view"></main>
    <footer class="mkl-foot" id="foot"></footer>`
}

function headerActionsHtml(): string {
  const busy = state.loading
  return `${state.installed ? '' : `<button type="button" class="mkl-icon-btn" data-act="install" aria-label="Pasang aplikasi" title="Pasang aplikasi">${ic('download', 18)}</button>`}
    <button type="button" class="mkl-icon-btn" data-act="info" aria-label="Cara baca angka" title="Cara baca angka">${ic('info', 18)}</button>
    <button type="button" class="mkl-icon-btn${busy ? ' is-busy' : ''}" data-act="refresh" aria-label="Segarkan data" title="Segarkan data"${busy ? ' disabled' : ''}>${ic('refresh', 18)}</button>`
}

function renderHeader(): void {
  const el = document.getElementById('hdr-actions')
  if (el) el.innerHTML = headerActionsHtml()
}

function renderFooter(): void {
  const el = document.getElementById('foot')
  if (!el) return
  el.innerHTML = `<p><b>Motion Klip Live</b> · baca dari Google Sheet “MotionKlip Submit” (cuma pas dibuka / Segarkan). Sheet-nya nggak pernah diubah.</p>
    <p>Potensi anggaran = views dihitung ÷ 1.000 × CPM · tiap link maks maks claim · <button type="button" class="mkl-linkbtn" data-act="info">Cara baca angka</button></p>`
}

// ---------- status line, banner error, peringatan ----------

function statusInnerHtml(): string {
  const d = state.data
  if (!d) {
    if (state.loading) {
      return `<div class="mk-statusline"><span class="mk-dot is-live"></span><span class="mk-status-text">Memuat dari sheet</span><span>· ${esc(state.progressText)}</span></div>`
    }
    return ''
  }
  if (state.loading) {
    return `<div class="mk-statusline"><span class="mk-dot is-live"></span><span class="mk-status-text">Menyegarkan</span><span>· ${esc(state.progressText)}</span></div>`
  }
  const live = state.origin === 'live'
  return `<div class="mk-statusline">
    <span class="mk-dot ${live ? 'is-live' : 'is-cache'}"></span>
    <span class="mk-status-text">${live ? 'Sheet ditarik' : 'Salinan HP · tarikan'} ${esc(fmtStamp(state.fetchedAt))} WIB</span>
    <span class="mk-status-time">${live ? '· bukan real-time, cuma ditarik pas aplikasi dibuka atau tombol Segarkan ditekan' : '· belum tersambung ulang ke sheet'}</span>
  </div>`
}

function bannerHtml(): string {
  if (!state.error) return ''
  const hasData = Boolean(state.data)
  const msg = `Gagal ambil data terbaru: ${state.error}.`
  return `<div class="mk-banner" role="alert">${ic('alert', 18)}<div class="mk-banner-body"><p>${esc(msg)}</p>${hasData ? `<p>Yang tampil sekarang salinan terakhir (${esc(fmtStamp(state.fetchedAt))} WIB).</p>` : ''}<button type="button" class="mk-banner-btn" data-act="refresh"${state.loading ? ' disabled' : ''}>Coba lagi</button></div></div>`
}

function warnHtml(): string {
  const w = state.data?.warn ?? []
  if (!w.length) return ''
  return w.map((m) => `<p class="mk-warn">${ic('info', 12)} ${esc(m)}</p>`).join('')
}

function statusSlotHtml(): string {
  return statusInnerHtml() + bannerHtml() + warnHtml()
}

function updateStatusDom(): void {
  const el = document.getElementById('status-slot')
  if (el) el.innerHTML = statusSlotHtml()
}

// ---------- daftar & ringkasan ----------

function campaignList(tab: TabKey): Campaign[] {
  return tab === 'clipper' ? state.data?.clipper ?? [] : state.data?.ugc ?? []
}

function filteredSorted(tab: TabKey): Campaign[] {
  let list = campaignList(tab)
  const q = state.q.trim().toLowerCase()
  if (q) list = list.filter((c) => c.name.toLowerCase().includes(q))
  if (tab === 'clipper' && state.cpmOnly) list = list.filter((c) => cpmInfo(metaFor(c.name)) !== null)
  const out = [...list]
  switch (state.sort) {
    case 'views':
      out.sort((a, b) => capInfo(b).camp.viewsKept - capInfo(a).camp.viewsKept || b.rows - a.rows)
      break
    case 'people':
      out.sort((a, b) => b.people - a.people || b.rows - a.rows)
      break
    case 'az':
      out.sort((a, b) => a.name.localeCompare(b.name, 'id'))
      break
    default:
      return sortByNewest(out)
  }
  return out
}

function sisaBadge(pct: number | null): string {
  if (pct === null) return ''
  const tone = pct <= 0 ? 'is-dead' : pct < 10 ? 'is-low' : pct < 35 ? 'is-mid' : 'is-ok'
  return `<span class="mk-sisa ${tone}" title="Angka dari tab SISA BUDGET di sheet (tulisan admin), bukan hitungan aplikasi">Sisa ${fmtPct(pct)}% · sheet</span>`
}

function specHtml(label: string, text: string | null, prefix = ''): string {
  return `<div class="mk-spec"><span class="mk-spec-label">${esc(label)}</span>${
    text !== null ? `<span class="mk-spec-value">${esc(prefix + text)}</span>` : '<span class="mk-spec-value is-na">Belum ada</span>'
  }</div>`
}

function cardHtml(c: Campaign, tab: TabKey): string {
  const meta = tab === 'clipper' ? metaFor(c.name) : null
  const ci: CapInfo = tab === 'clipper' ? capInfo(c) : { camp: c, cap: null, trimmed: 0, hit: 0 }
  const cc = ci.camp
  const pot = potensiOf(cc, meta)
  const cpm = pot ? (pot.info.via === 'tarif' ? `≈ ${fmtRupiah(pot.info.cpm)}` : fmtRupiah(pot.info.cpm)) : null
  const min = meta && meta.minClaim !== null ? fmtInt(meta.minClaim) : null
  const max = meta && meta.maxClaim !== null ? fmtInt(meta.maxClaim) : null
  const capNote =
    ci.hit > 0 && ci.cap !== null
      ? `<span class="mk-capnote is-on">${ic('info', 12)} ${fmtInt(ci.hit)} link lewat batas maks claim, dihitung maks ${fmtInt(ci.cap)} views/link</span>`
      : ''
  return `<li><button type="button" class="mk-card" data-act="open" data-tab="${tab}" data-name="${esc(c.name)}">
    <span class="mk-card-head"><span class="mk-card-name">${esc(c.name)}</span>${sisaBadge(c.sisaPct)}</span>
    <span class="mk-specs">${specHtml('CPM', cpm)}${specHtml('Min claim', min)}${specHtml('Maks claim', max)}</span>
    <span class="mk-card-stats"><b>${fmtInt(c.people)}</b> orang submit · <b>${fmtInt(c.links)}</b> link</span>
    ${capNote}
    <span class="mk-card-foot">
      <span class="mk-card-views">${fmtViewsShort(cc.viewsKept)} views</span>
      ${pot ? `<span class="mk-card-pot">Potensi <b>${fmtRupiah(pot.amount)}</b></span>` : '<span class="mk-card-pot is-na">CPM belum ada</span>'}
    </span>
  </button></li>`
}

function listRegionHtml(tab: TabKey): string {
  const all = campaignList(tab)
  const list = filteredSorted(tab)
  const q = state.q.trim()
  let count: string
  if (q) count = `${fmtInt(list.length)} dari ${fmtInt(all.length)} campaign cocok sama “${esc(q)}”`
  else if (tab === 'clipper' && state.cpmOnly) count = `${fmtInt(list.length)} campaign yang CPM-nya udah ada`
  else count = `${fmtInt(all.length)} campaign`
  if (!list.length) {
    return `<div class="mk-countline">${count}</div>
      <div class="mk-empty"><b>Nggak ada yang cocok</b><p>Coba kata kunci lain atau hapus filter.</p><div class="mk-empty-actions"><button type="button" class="mk-btn mk-btn-outline" data-act="reset-filter">Reset pencarian &amp; filter</button></div></div>`
  }
  return `<div class="mk-countline">${count}</div>
    <ul class="mk-list">${list.map((c) => cardHtml(c, tab)).join('')}</ul>
    <p class="mkl-list-end">${tab === 'clipper' ? '<b>Sumber:</b> nama campaign, submitter, link, views, dan “Sisa %” dari sheet (ditarik manual, bukan real-time). CPM, min &amp; maks claim = isian manual dari announcement Discord, bukan dari sheet; “Belum ada” artinya belum ada datanya. Views dihitung: tiap link maks maks claim kalau maks claim-nya udah diisi.' : 'UGC belum punya data CPM/min/maks claim.'}</p>`
}

function updateListRegion(): void {
  const el = document.getElementById('list-region')
  if (el) el.innerHTML = listRegionHtml(state.tab)
  const cs = document.getElementById('clear-slot')
  if (cs) cs.innerHTML = state.q ? `<button type="button" class="mk-search-clear" data-act="clear-q" aria-label="Hapus pencarian">${ic('x', 14)}</button>` : ''
}

function summaryHtml(tab: TabKey): string {
  const list = campaignList(tab)
  let rows = 0
  let views = 0
  let approve = 0
  for (const c of list) {
    rows += c.rows
    views += tab === 'clipper' ? capInfo(c).camp.viewsKept : c.viewsKept
    approve += c.approve
  }
  if (tab === 'ugc') {
    return `<section class="mk-summary" aria-label="Ringkasan UGC">
      <div class="mk-summary-grid">
        <div><span>Campaign UGC</span><b>${fmtInt(list.length)}</b></div>
        <div><span>Kiriman</span><b>${fmtInt(rows)}</b></div>
        <div><span>Views dihitung</span><b>${fmtViewsShort(views)}</b></div>
        <div><span>Approve</span><b>${fmtInt(approve)}</b></div>
      </div>
      <p class="mk-summary-note">UGC belum ada data CPM, jadi potensi anggaran belum bisa dihitung.</p>
    </section>`
  }
  let potTotal = 0
  let withCpm = 0
  for (const c of list) {
    const p = potensiOf(capInfo(c).camp, metaFor(c.name))
    if (p) {
      potTotal += p.amount
      withCpm++
    }
  }
  const rest = list.length - withCpm
  const note =
    withCpm === 0
      ? 'Belum ada campaign yang CPM-nya diketahui (CPM isian manual, bukan dari sheet), jadi potensi anggaran belum bisa dihitung.'
      : `Potensi = views dihitung ÷ 1.000 × CPM, totalnya dari ${fmtInt(withCpm)} campaign yang CPM-nya udah ada. CPM = isian manual dari announcement Discord, bukan dari sheet, jadi ini perkiraan.${rest > 0 ? ` ${fmtInt(rest)} campaign lain belum ada CPM jadi belum dihitung.` : ''}`
  return `<section class="mk-summary" aria-label="Ringkasan CLIPPER">
    <div class="mk-summary-grid">
      <div><span>Campaign</span><b>${fmtInt(list.length)}</b></div>
      <div><span>Kiriman</span><b>${fmtInt(rows)}</b></div>
      <div><span>Views dihitung</span><b>${fmtViewsShort(views)}</b></div>
      <div><span>Potensi</span><b>${fmtRupiahShort(potTotal)}</b></div>
    </div>
    <p class="mk-summary-note">${note}</p>
  </section>`
}

const INSTALL_HINT =
  'Biar kayak aplikasi beneran: pasang ke layar utama, kebuka tanpa address bar dan bisa dibuka walau sinyal jelek.'

function installCtaHtml(): string {
  if (state.installed || state.hintDismissed) return ''
  return `<div class="mkl-install">
    <div class="mkl-install-top">
      <img src="./icons/icon-192.png" alt="" width="36" height="36">
      <div class="mkl-install-txt"><b>Pasang Motion Klip di HP</b><span>${esc(INSTALL_HINT)}</span></div>
      <button type="button" class="mkl-install-x" data-act="dismiss-install" aria-label="Tutup tawaran pasang">${ic('x', 16)}</button>
    </div>
    <button type="button" class="mk-btn mk-btn-primary mkl-install-btn" data-act="install">${ic('download', 16)} Pasang aplikasi</button>
  </div>`
}

function kirimCtaHtml(): string {
  return `<button type="button" class="mkl-cta" data-act="kirim-open">
    <span class="mkl-cta-ic">${ic('inbox', 18)}</span>
    <span class="mkl-cta-tx"><b>Kirim info campaign</b><span>Upload screenshot atau tempel pengumuman Discord, CPM &amp; min/maks claim-nya kebaca otomatis.</span></span>
    ${ic('chevron-right', 16)}
  </button>`
}

function skeletonHtml(): string {
  return `<div class="mk-skel" aria-label="Memuat data">
    <div class="mk-skel-block mk-skel-summary"></div>
    <div class="mk-skel-block mk-skel-search"></div>
    <div class="mk-skel-block mk-skel-card"></div>
    <div class="mk-skel-block mk-skel-card"></div>
    <div class="mk-skel-block mk-skel-card"></div>
  </div>`
}

const SORT_LABEL: Record<SortKey, string> = { newest: 'Terbaru', views: 'Views', people: 'Submitter', az: 'A–Z' }

function listHtml(): string {
  const tab = state.tab
  if (!state.data) {
    if (state.loading) {
      return `<div id="status-slot">${statusSlotHtml()}</div>${skeletonHtml()}`
    }
    return `<div id="status-slot">${statusSlotHtml()}</div>
      <div class="mk-empty mk-empty-big">${ic('alert', 28)}<b>Belum bisa ambil data dari sheet</b><p>${esc(state.error ?? 'Coba lagi bentar lagi.')}</p><div class="mk-empty-actions"><button type="button" class="mk-btn mk-btn-primary" data-act="refresh">${ic('refresh', 16)} Coba lagi</button><button type="button" class="mk-btn mk-btn-outline" data-act="info">Cara baca angka</button></div></div>`
  }
  const counts: Record<TabKey, number> = { clipper: state.data.clipper.length, ugc: state.data.ugc.length }
  const chips = (Object.keys(SORT_LABEL) as SortKey[])
    .map(
      (k) =>
        `<button type="button" class="mk-chip${state.sort === k ? ' is-active' : ''}" data-act="sort" data-sort="${k}" aria-pressed="${state.sort === k}">${SORT_LABEL[k]}</button>`,
    )
    .join('')
  return `<div id="status-slot">${statusSlotHtml()}</div>
    <div class="mkl-tabs" role="tablist" aria-label="Jenis campaign">
      <button type="button" role="tab" aria-selected="${tab === 'clipper'}" class="mkl-tab${tab === 'clipper' ? ' is-active' : ''}" data-act="switch-tab" data-tab="clipper">CLIPPER <span>${fmtInt(counts.clipper)}</span></button>
      <button type="button" role="tab" aria-selected="${tab === 'ugc'}" class="mkl-tab${tab === 'ugc' ? ' is-active' : ''}" data-act="switch-tab" data-tab="ugc">UGC <span>${fmtInt(counts.ugc)}</span></button>
    </div>
    ${summaryHtml(tab)}
    ${kirimCtaHtml()}
    ${installCtaHtml()}
    <label class="mk-search">
      ${ic('search', 16)}
      <input id="q" type="search" inputmode="search" enterkeyhint="search" placeholder="Cari campaign…" value="${esc(state.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Cari campaign">
      <span id="clear-slot">${state.q ? `<button type="button" class="mk-search-clear" data-act="clear-q" aria-label="Hapus pencarian">${ic('x', 14)}</button>` : ''}</span>
    </label>
    <div class="mk-chiprow" role="group" aria-label="Urutkan">
      ${chips}
      ${tab === 'clipper' ? `<span class="mk-chip-sep"></span><button type="button" class="mk-chip${state.cpmOnly ? ' is-active' : ''}" data-act="toggle-cpm" aria-pressed="${state.cpmOnly}">CPM diketahui</button>` : ''}
    </div>
    <div id="list-region">${listRegionHtml(tab)}</div>`
}

// ---------- detail campaign ----------

const STAT_TONE: Record<StatusKey, string> = {
  APPROVE: 'is-green',
  'SUDAH MASUK LIST PO': 'is-violet',
  'SEDANG DITINJAU': 'is-amber',
  LAINNYA: 'is-slate',
  DITOLAK: 'is-red',
}

function statRow(c: Campaign, key: StatusKey): string {
  const count =
    key === 'APPROVE' ? c.approve : key === 'SUDAH MASUK LIST PO' ? c.listpo : key === 'SEDANG DITINJAU' ? c.review : key === 'DITOLAK' ? c.reject : c.other
  const views =
    key === 'APPROVE' ? c.viewsApprove : key === 'SUDAH MASUK LIST PO' ? c.viewsListPo : key === 'SEDANG DITINJAU' ? c.viewsReview : key === 'DITOLAK' ? c.viewsRejected : c.viewsOther
  return `<div class="mk-statrow${count ? '' : ' is-off'}">
    <span class="mk-statrow-main"><span class="mk-tag ${STAT_TONE[key]}">${esc(STATUS_LABEL[key])}</span></span>
    <span class="mk-statrow-right">${count ? `<b>${fmtInt(count)}</b> kiriman · ${fmtViewsShort(views)} views` : '<b>0</b>'}</span>
  </div>`
}

function personMetaText(p: PersonRow, cap: number | null): string {
  const pc = personCap(p, cap)
  const parts = [`${fmtInt(p[1])} kiriman`, `${fmtInt(p[2])} link`, `${fmtViewsShort(pc.kept)} views`]
  if (pc.hit > 0 && cap !== null) parts.push(`${fmtInt(pc.hit)} link kena batas maks (${fmtInt(cap)}/link)`)
  if (pc.rejected > 0) parts.push(`${fmtViewsShort(pc.rejected)} ditolak`)
  return parts.join(' · ')
}

function peoplePanelHtml(c: Campaign, det: Record<string, PersonRow[]>, cap: number | null): string {
  const people = det[c.name]
  const head = `<div class="mk-panel-head"><h3>Submitter (${fmtInt(c.people)} orang)</h3><span class="mkl-panel-sub">paling baru di atas</span></div>`
  if (!people) {
    return `<section class="mk-panel">${head}<p class="mk-note">Daftar submitter nggak ikut kesimpan di salinan offline. Tekan Segarkan pas online buat memuat namanya.</p></section>`
  }
  if (!people.length) {
    return `<section class="mk-panel">${head}<p class="mk-note">Belum ada nama submitter di sheet buat campaign ini.</p></section>`
  }
  const shown = state.showAll ? people : people.slice(0, PEOPLE_PREVIEW)
  const rows = shown
    .map((p, i) => {
      const hit = cap !== null ? personCap(p, cap).hit : 0
      return `<li class="mkl-person${hit > 0 ? ' is-capped' : ''}">
        <span class="mkl-num">${i + 1}</span>
        <div class="mkl-person-main">
          <span class="mkl-person-name">${esc(p[0])}</span>
          <span class="mkl-person-meta">${esc(personMetaText(p, cap))}</span>
        </div>
        <span class="mk-tag ${personStatusTone(p[6])}">${esc(personStatusLabel(p[6]))}</span>
      </li>`
    })
    .join('')
  const more =
    people.length > PEOPLE_PREVIEW
      ? state.showAll
        ? `<button type="button" class="mk-btn mk-btn-outline mkl-more" data-act="less-people">Tampilkan lebih sedikit</button>`
        : `<button type="button" class="mk-btn mk-btn-outline mkl-more" data-act="more-people">Lihat semua ${fmtInt(people.length)} orang</button>`
      : ''
  return `<section class="mk-panel">${head}
    <p class="mk-note mkl-people-note">Urut dari yang paling baru submit. Nomor = urutan, tag = status kiriman terakhirnya.${cap !== null ? ` Views tiap orang dihitung maks ${fmtInt(cap)} per link (maks claim); yang kena batas ditandai.` : ''}</p>
    <ol class="mkl-people">${rows}</ol>${more}
  </section>`
}

function infoValue(text: string | null | undefined): string {
  return text ? `<dd>${esc(text)}</dd>` : '<dd class="is-na">Belum ada</dd>'
}

function metaPanelHtml(c: Campaign): string {
  const m = metaFor(c.name) ?? emptyMeta()
  return `<section class="mk-panel">
    <div class="mk-panel-head"><h3>Info campaign</h3><button type="button" class="mk-text-btn" data-act="edit-meta" data-name="${esc(c.name)}">${ic('edit', 14)} Ubah</button></div>
    <p class="mk-source mk-src-note">Isian manual (dari announcement Discord / diketik sendiri di HP ini), bukan dari sheet. Yang “Belum ada” artinya belum ada datanya, bukan nol.</p>
    <dl class="mk-info-grid">
      <div class="mk-info-item"><dt>CPM</dt>${m.cpm !== null ? `<dd>${esc(fmtRupiah(m.cpm))}</dd>` : '<dd class="is-na">Belum ada</dd>'}</div>
      <div class="mk-info-item"><dt>Tarif</dt>${infoValue(m.tarif)}</div>
      <div class="mk-info-item"><dt>Min claim (views)</dt>${m.minClaim !== null ? `<dd>${esc(fmtInt(m.minClaim))} views</dd>` : '<dd class="is-na">Belum ada</dd>'}</div>
      <div class="mk-info-item"><dt>Maks claim (views)</dt>${m.maxClaim !== null ? `<dd>${esc(fmtInt(m.maxClaim))} views</dd>` : '<dd class="is-na">Belum ada</dd>'}</div>
      <div class="mk-info-item"><dt>Platform</dt>${infoValue(m.platform)}</div>
      <div class="mk-info-item"><dt>Kategori</dt>${infoValue(m.kategori)}</div>
      <div class="mk-info-item"><dt>Pembayaran</dt>${infoValue(m.pembayaran)}</div>
      <div class="mk-info-item"><dt>Deadline</dt>${infoValue(m.deadline)}</div>
    </dl>
    ${m.catatan ? `<p class="mk-note"><b>Catatan:</b> ${esc(m.catatan)}</p>` : ''}
    ${m.sumber ? `<p class="mk-source">Sumber info: ${esc(m.sumber)}${hasOverride(c.name) ? ' · ada isian yang kamu ubah di HP ini' : ''}</p>` : hasOverride(c.name) ? `<p class="mk-source">Ada isian yang kamu ubah di HP ini (nggak mengubah sheet).</p>` : ''}
  </section>`
}

function detailHtml(tab: TabKey, name: string): string {
  const raw = campaignList(tab).find((x) => x.name === name)
  const back = `<button type="button" class="mk-back" data-act="back">${ic('chevron-left', 18)} Semua campaign</button>`
  if (!raw) {
    return `<div id="status-slot">${statusSlotHtml()}</div>
      <section class="mk-detail">${back}
        <div class="mk-empty mk-empty-big"><b>Campaign nggak ketemu</b><p>“${esc(name)}” udah nggak ada di data terbaru (mungkin namanya diubah di sheet).</p><div class="mk-empty-actions"><button type="button" class="mk-btn mk-btn-primary" data-act="back">Balik ke daftar campaign</button></div></div>
      </section>`
  }

  const ci: CapInfo = tab === 'clipper' ? capInfo(raw) : { camp: raw, cap: null, trimmed: 0, hit: 0 }
  const c = ci.camp
  const meta = tab === 'clipper' ? metaFor(c.name) : null

  let potHtml = ''
  if (tab === 'clipper') {
    const pot = potensiOf(c, meta)
    if (pot) {
      const hint =
        pot.info.via === 'tarif'
          ? `CPM dihitung dari tarif paket: ${meta?.tarif}.`
          : meta?.tarif
            ? `Setara tarif ${meta.tarif}.`
            : ''
      potHtml = `<div class="mk-pot-block">
        <p class="mk-pot-label">Potensi anggaran <span class="mk-est">perkiraan</span></p>
        <p class="mk-pot-value">${esc(fmtRupiah(pot.amount))}</p>
        <p class="mk-pot-formula">${esc(fmtInt(c.viewsKept))} views ÷ 1.000 × ${esc(fmtRupiah(pot.info.cpm))} = ${esc(fmtRupiah(pot.amount))}</p>
        <p class="mk-pot-hint">${hint ? esc(hint) + ' ' : ''}CPM ${esc(fmtRupiah(pot.info.cpm))} = isian manual${meta?.sumber ? ` (${esc(meta.sumber)})` : ''}, bukan angka dari sheet. Ini hitungan perkiraan, bukan saldo budget real-time.</p>
      </div>`
    } else {
      potHtml = `<div class="mk-pot-block is-na">
        <p class="mk-pot-label">Potensi anggaran <span class="mk-est">perkiraan</span></p>
        <p class="mk-pot-value is-na">Belum bisa dihitung</p>
        <p class="mk-pot-formula">Dari ${esc(fmtInt(c.viewsKept))} views dihitung.</p>
        <p class="mk-pot-hint">CPM (atau tarif paket) campaign ini belum ada. Tekan <b>Ubah</b> di Info campaign atau <b>Kirim info campaign</b> buat ngisi angka dari announcement Discord.</p>
      </div>`
    }
  }

  let capHtml = ''
  if (tab === 'clipper') {
    if (ci.cap !== null) {
      capHtml =
        ci.hit > 0
          ? `<p class="mk-capnote is-on">${ic('info', 13)} <span>Tiap link dihitung maks <b>${esc(fmtInt(ci.cap))} views</b> (maks claim). <b>${esc(fmtInt(ci.hit))} link</b> di atas batas dipotong, total <b>${esc(fmtInt(ci.trimmed))} views</b> nggak ikut dihitung.</span></p>`
          : `<p class="mk-capnote">${ic('info', 13)} <span>Tiap link dihitung maks <b>${esc(fmtInt(ci.cap))} views</b> (maks claim). Belum ada link yang lewat batas.</span></p>`
    } else {
      capHtml = `<p class="mk-capnote">${ic('info', 13)} <span>Maks claim campaign ini belum diisi, jadi views dihitung apa adanya (belum dibatasi). Bisa diisi lewat <b>Ubah</b> atau <b>Kirim info campaign</b>.</span></p>`
    }
  }

  const sisaSrc = c.sisaPct !== null ? `<p class="mk-source mk-sisa-src">Sisa ${esc(fmtPct(c.sisaPct))}% = angka di tab SISA BUDGET sheet (tulisan admin, bukan hitungan aplikasi).</p>` : ''

  const hero = `<section class="mk-hero">
    <div class="mk-hero-top">
      <div class="mk-hero-title">
        <p class="mk-eyebrow">Campaign · ${tab === 'clipper' ? 'CLIPPER' : 'UGC'}</p>
        <h2 class="mk-hero-name">${esc(c.name)}</h2>
      </div>
      ${sisaBadge(c.sisaPct)}
    </div>
    ${sisaSrc}
    ${potHtml}
    <div class="mk-kpis">
      <div class="mk-kpi"><p class="mk-kpi-label">Orang submit</p><p class="mk-kpi-value">${fmtInt(c.people)}</p></div>
      <div class="mk-kpi"><p class="mk-kpi-label">Link</p><p class="mk-kpi-value">${fmtInt(c.links)}</p></div>
      <div class="mk-kpi"><p class="mk-kpi-label">Kiriman</p><p class="mk-kpi-value">${fmtInt(c.rows)}</p></div>
      <div class="mk-kpi"><p class="mk-kpi-label">Approve</p><p class="mk-kpi-value">${fmtInt(c.approve)}</p></div>
    </div>
    <div class="mk-nilai">
      <div><span>Views dihitung${ci.hit > 0 ? ' (setelah batas maks claim)' : ''}</span><b>${fmtViewsShort(c.viewsKept)}</b></div>
      <div><span>Views ditolak</span><b>${fmtViewsShort(c.viewsRejected)}</b></div>
    </div>
    ${capHtml}
    <p class="mk-hero-note">${tab === 'clipper' ? 'Views dihitung = jumlah views semua kiriman yang bukan DITOLAK. Kalau maks claim udah diisi, tiap link dihitung maksimal sebesar maks claim. Potensi = views dihitung ÷ 1.000 × CPM (CPM isian manual, bukan dari sheet).' : 'UGC belum ada data CPM/tarif, jadi potensi anggaran belum dihitung. Views dihitung = semua views kiriman yang bukan DITOLAK.'}</p>
  </section>`

  const statPanel = `<section class="mk-panel">
    <div class="mk-panel-head"><h3>Rincian status</h3><span class="mkl-panel-sub">${fmtInt(c.rows)} kiriman</span></div>
    <div class="mk-statlist">${STATUS_ORDER.map((k) => statRow(c, k)).join('')}</div>
    <p class="mk-source">Nomor baris terakhir di sheet: ${fmtInt(c.lastRow)} (makin besar = makin baru).</p>
  </section>`

  return `<div id="status-slot">${statusSlotHtml()}</div>
    <section class="mk-detail">${back}${hero}${tab === 'clipper' ? metaPanelHtml(c) : ''}${statPanel}${peoplePanelHtml(c, tab === 'clipper' ? state.data?.det ?? {} : state.data?.detU ?? {}, tab === 'clipper' ? ci.cap : null)}</section>`
}

// ---------- kirim info campaign (screenshot / tempel teks) ----------

interface KirimBlock {
  name: string | null
  meta: Partial<CampaignMeta>
  filled: string[]
  raw: string
  query: string
  savedTo: string | null
}

const kirim = {
  text: '',
  source: '' as '' | 'screenshot' | 'teks',
  busy: false,
  progress: null as OcrProgress | null,
  preview: '',
  error: '',
  note: '',
  blocks: [] as KirimBlock[],
}

const OCR_ERR: Record<string, string> = {
  load: 'Mesin baca gambar belum berhasil dimuat (file OCR gagal diunduh). Cek koneksi internet, terus coba lagi. Sementara itu, tempel teks pengumumannya di kotak "Teks pengumuman" di bawah, nanti dibaca otomatis.',
  timeout: 'Kebaca gambar kelamaan (lewat 3 menit). Coba screenshot yang lebih kecil (potong bagian pengumumannya aja), atau tempel teksnya di kotak "Teks pengumuman" di bawah.',
  unsupported: 'Browser atau HP ini nggak dukung mesin baca gambar di dalam aplikasi. Tempel teks pengumumannya di kotak "Teks pengumuman" di bawah, nanti dibaca otomatis.',
  image: 'Gambar-nya nggak bisa dibuka. Pastikan file-nya JPG atau PNG (bukan HEIC/PDF), atau screenshot ulang terus coba lagi.',
  engine: 'Gambar belum berhasil dibaca. Coba lagi, atau tempel teks pengumumannya di kotak "Teks pengumuman" di bawah.',
}

function clipperNames(): string[] {
  return (state.data?.clipper ?? []).map((c) => c.name)
}

function resolvePick(query: string, names: string[]): string | null {
  const q = query.trim()
  if (!q) return null
  const lq = q.toLowerCase()
  const exact = names.find((n) => n.toLowerCase() === lq)
  if (exact) return exact
  return autoPickCampaign(q, names) || null
}

function kirimSugHtml(b: KirimBlock, i: number): string {
  const q = b.query.trim()
  if (!q) return ''
  const names = clipperNames()
  if (names.some((n) => n.toLowerCase() === q.toLowerCase())) return ''
  const res = matchCampaigns(q, names, 5, 0.25)
  if (!res.length) return '<p class="kl-sughint">Nama campaign belum ketemu di daftar. Coba ketik nama lain.</p>'
  return `<div class="kl-sug" role="listbox" aria-label="Saran campaign">${res
    .map((r) => `<button type="button" class="kl-sug-item" data-act="kp-use" data-i="${i}" data-name="${esc(r.name)}">${esc(r.name)}</button>`)
    .join('')}</div>`
}

function kirimFacts(m: Partial<CampaignMeta>): string[] {
  const f: string[] = []
  if (m.cpm !== null && m.cpm !== undefined) f.push(`CPM ${fmtRupiah(m.cpm)}`)
  if (m.tarif) f.push(`Tarif ${m.tarif}`)
  if (m.minClaim !== null && m.minClaim !== undefined) f.push(`Min claim ${fmtInt(m.minClaim)} views`)
  if (m.maxClaim !== null && m.maxClaim !== undefined) f.push(`Maks claim ${fmtInt(m.maxClaim)} views`)
  if (m.platform) f.push(`Platform ${m.platform}`)
  if (m.kategori) f.push(`Kategori ${m.kategori}`)
  if (m.pembayaran) f.push(`Bayar ${m.pembayaran}`)
  if (m.deadline) f.push(`Deadline ${m.deadline}`)
  if (m.catatan) f.push(`Catatan ${m.catatan}`)
  return f
}

function kirimBlockHtml(b: KirimBlock, i: number): string {
  const pick = resolvePick(b.query, clipperNames())
  const facts = kirimFacts(b.meta)
  const factsHtml = facts.length
    ? `<div class="kl-facts">${facts.map((f) => `<span class="kl-fact">${esc(f)}</span>`).join('')}</div>`
    : '<p class="kl-sughint">Belum ada angka yang kebaca dari blok ini.</p>'
  const rawHtml = b.raw ? `<details class="kl-raw"><summary>Teks yang kebaca</summary><pre>${esc(b.raw)}</pre></details>` : ''
  const action = b.savedTo
    ? `<p class="kl-ok">${ic('check', 14)} Tersimpan ke <b>${esc(b.savedTo)}</b>. <button type="button" class="mk-text-btn" data-act="open" data-tab="clipper" data-name="${esc(b.savedTo)}">Lihat campaign</button></p>`
    : `<label class="kl-label" for="kp-${i}">Masukin ke campaign</label>
      <input id="kp-${i}" class="mk-input" type="text" data-kirim-pick="${i}" value="${esc(b.query)}" placeholder="Ketik nama campaign…" autocomplete="off" autocapitalize="off" spellcheck="false">
      <div id="kp-sug-${i}">${kirimSugHtml(b, i)}</div>
      <button type="button" id="kp-save-${i}" class="mk-btn mk-btn-primary kl-save" data-act="kp-save" data-i="${i}"${pick ? '' : ' disabled'}>${pick ? `Simpan info ke ${esc(pick)}` : 'Pilih campaign dulu'}</button>`
  return `<div class="kl-block">
    <div class="kl-block-head"><b>Info #${i + 1}${b.name ? ` · ${esc(b.name)}` : ''}</b>${b.savedTo ? '<span class="mk-tag is-green">Tersimpan</span>' : ''}</div>
    ${factsHtml}
    ${action}
    ${rawHtml}
  </div>`
}

function kirimHtml(): string {
  if (!state.data) {
    if (state.loading) return `<div id="status-slot">${statusSlotHtml()}</div>${skeletonHtml()}`
    return errorStateHtml()
  }
  const p = kirim.progress
  const busy = kirim.busy
  const progress = busy
    ? `<div class="kl-progress"><div class="kl-bar"><i style="width:${Math.max(3, Math.min(100, Math.round(p?.pct ?? 4)))}%"></i></div><p class="kl-progtext">${esc(p?.label ?? 'Menyiapkan…')}</p><p class="kl-sughint">Pertama kali dipakai, mesin baca (~5 MB) diunduh dulu. Butuh koneksi internet.</p></div>`
    : ''
  const blocks = kirim.blocks
  return `<div id="status-slot">${statusSlotHtml()}</div>
  <section class="kl-page">
    <button type="button" class="mk-back" data-act="kirim-back">${ic('chevron-left', 18)} Semua campaign</button>
    <h2 class="kl-title">Kirim info campaign</h2>
    <p class="kl-sub">Upload screenshot pengumuman Discord atau tempel teksnya. Info yang kebaca (CPM, tarif, min &amp; maks claim, dll) disimpan ke campaign di HP ini aja. Nggak ngirim apa-apa ke Discord dan nggak ngubah sheet.</p>

    <section class="mk-panel kl-card">
      <div class="mk-panel-head"><h3>1 · Screenshot pengumuman</h3></div>
      ${kirim.preview ? `<div class="kl-preview"><img src="${esc(kirim.preview)}" alt="Pratinjau screenshot"></div>` : ''}
      <label class="mk-btn mk-btn-primary kl-file${busy ? ' is-busy' : ''}" for="kirim-file">${ic('inbox', 16)} ${busy ? 'Lagi baca gambar…' : kirim.preview ? 'Pilih gambar lain' : 'Pilih screenshot'}<input id="kirim-file" type="file" accept="image/*"${busy ? ' disabled' : ''}></label>
      ${progress}
      ${kirim.error ? `<p class="mk-form-error kl-err" role="alert">${ic('alert', 14)} <span>${esc(kirim.error)}</span></p>` : ''}
      ${kirim.note ? `<p class="kl-hint">${esc(kirim.note)}</p>` : ''}
    </section>

    <section class="mk-panel kl-card">
      <div class="mk-panel-head"><h3>2 · Teks pengumuman</h3></div>
      <p class="kl-sughint">Hasil baca screenshot bakal muncul di sini biar bisa dibenerin kalau ada yang salah. Bisa juga tempel teks pengumuman langsung dari Discord.</p>
      <textarea id="kirim-text" class="mk-input mk-textarea kl-text" rows="7" placeholder="Tempel teks pengumuman Discord di sini…" spellcheck="false">${esc(kirim.text)}</textarea>
      <button type="button" class="mk-btn mk-btn-outline kl-parse" data-act="kp-parse">Baca teks ini</button>
    </section>

    ${blocks.length ? `<section class="mk-panel kl-result"><div class="mk-panel-head"><h3>3 · Hasil (${blocks.length} info)</h3><button type="button" class="mk-text-btn" data-act="kp-clear">Hapus</button></div>${blocks.map((b, i) => kirimBlockHtml(b, i)).join('')}</section>` : ''}
  </section>`
}

async function handleScreenshot(file: File | null | undefined): Promise<void> {
  if (!file || kirim.busy) return
  if (!/^image\//i.test(file.type || '')) {
    kirim.error = 'File-nya bukan gambar. Pilih file screenshot (JPG atau PNG).'
    renderView()
    return
  }
  if (file.size > 25 * 1024 * 1024) {
    kirim.error = 'Gambar-nya kegedean (maks 25 MB). Coba screenshot ulang atau kecilin dulu.'
    renderView()
    return
  }
  if (kirim.preview) {
    try {
      URL.revokeObjectURL(kirim.preview)
    } catch {
      /* abaikan */
    }
  }
  kirim.preview = URL.createObjectURL(file)
  kirim.busy = true
  kirim.error = ''
  kirim.note = ''
  kirim.blocks = []
  kirim.progress = { label: 'Menyiapkan gambar…', pct: 4 }
  renderView()
  try {
    const res = await recognizeScreenshot(file, (p) => {
      kirim.progress = p
      const bar = document.querySelector('.kl-bar i') as HTMLElement | null
      const lab = document.querySelector('.kl-progtext')
      if (bar) bar.style.width = `${Math.max(3, Math.min(100, Math.round(p.pct)))}%`
      if (lab) lab.textContent = p.label
    })
    const text = (res.text || '').replace(/\r\n?/g, '\n').trim()
    kirim.busy = false
    kirim.progress = null
    if (!text) {
      kirim.error = 'Tulisan di screenshot nggak kebaca. Coba screenshot ulang yang lebih jelas, atau tempel teksnya di kotak "Teks pengumuman" di bawah.'
      renderView()
      return
    }
    kirim.text = text
    kirim.source = 'screenshot'
    applyKirimText(res.confidence)
  } catch (e) {
    kirim.busy = false
    kirim.progress = null
    const code = e instanceof OcrFail ? e.code : 'engine'
    kirim.error = OCR_ERR[code] ?? OCR_ERR.engine
    renderView()
  }
}

function applyKirimText(confidence?: number): void {
  const text = kirim.text.trim()
  kirim.note = ''
  kirim.blocks = []
  if (!text) {
    kirim.error = 'Kotak teksnya masih kosong. Tempel teks pengumuman atau pilih screenshot dulu.'
    renderView()
    return
  }
  kirim.error = ''
  const names = clipperNames()
  const parsed = parseAnnouncement(text)
  const useful = parsed.filter((b) => b.name || Object.keys(b.meta).length > 0)
  if (!useful.length) {
    kirim.note = 'Belum ada info campaign yang kebaca dari teks itu. Pastikan ada baris kayak "CPM: 6.000", "Minimal claim: 5.000 views", "Maksimal claim: 500.000 views", atau "Campaign: …".'
    if (confidence !== undefined && confidence < 55) kirim.note += ` Kualitas hasil baca gambar rendah (${Math.round(confidence)}%).`
    renderView()
    return
  }
  kirim.blocks = useful.map((b) => {
    const guess = b.name ?? ''
    const auto = guess ? autoPickCampaign(guess, names) : ''
    return { name: b.name, meta: b.meta, filled: b.filled, raw: b.raw, query: auto || guess, savedTo: null }
  })
  const withMeta = useful.filter((b) => kirimFacts(b.meta).length > 0).length
  if (withMeta === 0) {
    kirim.note = 'Nama campaign kebaca, tapi angka CPM/min/maks claim-nya belum ketemu. Bisa diisi manual lewat tombol Ubah di detail campaign.'
  } else if (confidence !== undefined) {
    kirim.note = `Dibaca dari screenshot (kualitas ${Math.round(confidence)}%). Cek lagi angkanya, benerin di kotak teks kalau ada yang salah, terus tekan "Baca teks ini".`
  } else {
    kirim.note = 'Cek lagi angkanya kalau ada yang salah, benerin di kotak teks, terus tekan "Baca teks ini".'
  }
  renderView()
}

function saveKirimBlock(i: number): void {
  const b = kirim.blocks[i]
  if (!b) return
  const pick = resolvePick(b.query, clipperNames())
  if (!pick) {
    kirim.error = 'Nama campaign belum cocok sama daftar. Pilih salah satu saran yang muncul di bawah kotak nama campaign.'
    renderView()
    return
  }
  const base = metaFor(pick) ?? emptyMeta()
  const merged: Record<string, unknown> = { ...base }
  for (const k of Object.keys(b.meta)) {
    const v = (b.meta as Record<string, unknown>)[k]
    if (v !== null && v !== undefined && v !== '') merged[k] = v
  }
  if (!b.meta.sumber) {
    merged.sumber = `Announcement Discord · ${kirim.source === 'screenshot' ? 'screenshot' : 'teks tempelan'} ${fmtStamp(Date.now())} WIB`
  }
  const old = overrideKey(pick)
  if (old && old !== pick) delete ovMeta[old]
  ovMeta[pick] = metaFrom(merged as Partial<CampaignMeta>)
  saveOverrides()
  b.savedTo = pick
  b.query = pick
  kirim.error = ''
  renderView()
  toast(`Info masuk ke ${pick}`)
}

function updateKirimPick(i: number): void {
  const b = kirim.blocks[i]
  if (!b) return
  const sug = document.getElementById(`kp-sug-${i}`)
  if (sug) sug.innerHTML = kirimSugHtml(b, i)
  const btn = document.getElementById(`kp-save-${i}`) as HTMLButtonElement | null
  if (btn) {
    const pick = resolvePick(b.query, clipperNames())
    btn.disabled = !pick
    btn.textContent = pick ? `Simpan info ke ${pick}` : 'Pilih campaign dulu'
  }
}

function errorStateHtml(): string {
  return `<div id="status-slot"></div>
    <div class="mk-empty mk-empty-big">${ic('alert', 28)}<b>Belum ada data</b><p>Data sheet belum berhasil diambil. Cek koneksi terus coba lagi.</p><div class="mk-empty-actions"><button type="button" class="mk-btn mk-btn-primary" data-act="refresh">${ic('refresh', 16)} Coba lagi</button></div></div>`
}

function viewHtml(): string {
  if (state.kirim) return kirimHtml()
  if (state.detail) return detailHtml(state.tab, state.detail)
  if (!state.data && !state.loading) return errorStateHtml()
  return listHtml()
}

function renderView(): void {
  const el = document.getElementById('view')
  if (el) el.innerHTML = viewHtml()
}

function renderAll(): void {
  renderHeader()
  renderView()
  renderFooter()
}

// ---------- dialog (info, cara pasang, ubah info) ----------

const FIELDS: Array<{ id: string; key: keyof CampaignMeta; label: string; num?: boolean; ph: string; area?: boolean }> = [
  { id: 'fm-cpm', key: 'cpm', label: 'CPM (Rp per 1.000 views)', num: true, ph: 'mis. 6000' },
  { id: 'fm-tarif', key: 'tarif', label: 'Tarif (kalau ada)', ph: 'mis. Rp30.000 per 5.000 views' },
  { id: 'fm-min', key: 'minClaim', label: 'Minimal claim (views)', num: true, ph: 'mis. 5000' },
  { id: 'fm-max', key: 'maxClaim', label: 'Maksimal claim (views per video)', num: true, ph: 'mis. 500000' },
  { id: 'fm-platform', key: 'platform', label: 'Platform', ph: 'mis. TikTok · Instagram' },
  { id: 'fm-kategori', key: 'kategori', label: 'Kategori', ph: 'mis. Gaming' },
  { id: 'fm-bayar', key: 'pembayaran', label: 'Pembayaran', ph: 'mis. Gopay & DANA' },
  { id: 'fm-deadline', key: 'deadline', label: 'Deadline', ph: 'mis. 31 Des 2026' },
  { id: 'fm-catatan', key: 'catatan', label: 'Catatan', ph: 'mis. Batas min & maks dihitung per video', area: true },
  { id: 'fm-sumber', key: 'sumber', label: 'Sumber info', ph: 'mis. Announcement Discord Motion Klip, 30 Des 2026' },
]

function infoSheetHtml(): string {
  const stamp = state.fetchedAt ? `${fmtStamp(state.fetchedAt)} WIB` : 'belum pernah'
  return `<div class="mkl-sheet" role="dialog" aria-modal="true" aria-label="Cara baca angka">
    <div class="mkl-sheet-head"><h2>Cara baca angka</h2><button type="button" class="mkl-sheet-x" data-act="close-dialog" aria-label="Tutup">${ic('x', 18)}</button></div>
    <div class="mk-info-body">
      <h4>Dari sheet (data yang ditarik, bukan real-time)</h4>
      <p>Nama campaign, jumlah kiriman, link, daftar submitter, status, views, dan angka <b>Sisa %</b> diambil dari Google Sheet <b>MotionKlip Submit</b>. Data cuma ditarik pas aplikasi dibuka atau tombol Segarkan ditekan, nggak ada tarik otomatis di latar belakang. Tarikan terakhir: <b>${esc(stamp)}</b>. Aplikasi cuma membaca, nggak pernah mengubah sheet.</p>
      <p><b>“Sisa X%”</b> itu tulisan di tab SISA BUDGET dari admin sheet. Aplikasi nggak ngitung persen itu dan nggak tahu saldo rupiahnya, jadi anggap aja catatan manual, bukan budget real-time.</p>
      <h4>Isian manual (bukan dari sheet)</h4>
      <p><b>CPM, tarif, min claim, maks claim, platform, kategori, pembayaran, deadline</b> = isian manual dari announcement Discord (diisi lewat tombol Ubah atau halaman Kirim info campaign). Bisa belum lengkap atau ketinggalan dari announcement terbaru. Yang tertulis “Belum ada” artinya belum ada datanya, bukan nol.</p>
      <h4>Ngitungnya gimana</h4>
      <p><b>1 baris = 1 kiriman.</b> Satu kiriman bisa isi beberapa link; jumlah views ditulis dalam kurung setelah link.</p>
      <p><b>Views dihitung</b> = views dari kiriman yang nggak ditolak. Status APPROVE, sudah masuk list PO, sedang ditinjau, dan tanpa status ikut dihitung; DITOLAK nggak.</p>
      <p><b>Batas maks claim per link:</b> kalau maks claim campaign udah diisi, tiap link dihitung paling besar sebesar maks claim. Contoh: maks claim 300.000 views tapi ada link 400.000 views → dihitung 300.000 views. Link yang lewat batas ditandai di daftar submitter. Kalau maks claim belum diisi, views dihitung apa adanya.</p>
      <p><b>Potensi anggaran = views dihitung ÷ 1.000 × CPM.</b> Ini perkiraan dari views × CPM manual, bukan sisa budget di sheet. Contoh: 8.996.440 views × CPM Rp6.000 → Rp53.978.640. Kalau CPM belum ada tapi tarif paketnya ada (misal Rp30.000 per 5.000 views), CPM = Rp30.000 ÷ 5 = Rp6.000.</p>
      <h4>Offline &amp; data tersimpan</h4>
      <p>Data terakhir disimpan di HP, jadi aplikasi tetap kebuka walau nggak ada internet. Waktu online, data diambil ulang pas aplikasi dibuka (minimal 45 detik sejak percobaan terakhir).</p>
      <h4>Kirim info campaign</h4>
      <p>Screenshot atau teks pengumuman Discord dibaca di HP ini, terus info campaign-nya disimpan di HP ini juga. Nggak ngirim apa-apa ke Discord dan nggak mengubah sheet.</p>
    </div>
  </div>`
}

function installSheetHtml(): string {
  return `<div class="mkl-sheet" role="dialog" aria-modal="true" aria-label="Cara pasang aplikasi">
    <div class="mkl-sheet-head"><h2>Pasang di layar utama</h2><button type="button" class="mkl-sheet-x" data-act="close-dialog" aria-label="Tutup">${ic('x', 18)}</button></div>
    <div class="mk-info-body">
      <p>Biar kebuka kayak aplikasi biasa (tanpa address bar dan ada ikonnya di layar utama), pasang lewat Chrome Android:</p>
      <ol class="mkl-steps">
        <li>Buka halaman ini di <b>Chrome</b>.</li>
        <li>Ketuk menu <b>⋮</b> di pojok kanan atas.</li>
        <li>Pilih <b>Instal aplikasi</b> (kalau nggak ada, pilih <b>Tambahkan ke layar utama</b>).</li>
        <li>Ketuk <b>Instal</b> / <b>Tambahkan</b>.</li>
      </ol>
      <p>Ikon <b>Motion Klip</b> bakal muncul di layar utama. Kalau opsinya nggak muncul, pastikan halaman ini dibuka langsung di Chrome (bukan browser di dalam aplikasi lain), terus coba lagi.</p>
    </div>
  </div>`
}

function editSheetHtml(name: string): string {
  const m = metaFor(name) ?? emptyMeta()
  const val = (k: keyof CampaignMeta): string => {
    const v = m[k]
    return v === null || v === undefined ? '' : String(v)
  }
  const fieldHtml = (f: (typeof FIELDS)[number]): string => {
    const v = val(f.key)
    if (f.area) {
      return `<label class="mk-field"><span>${esc(f.label)}</span><textarea id="${f.id}" class="mk-input mk-textarea" rows="2" placeholder="${esc(f.ph)}">${esc(v)}</textarea></label>`
    }
    return `<label class="mk-field"><span>${esc(f.label)}</span><input id="${f.id}" class="mk-input" type="text" ${f.num ? 'inputmode="numeric"' : ''} autocomplete="off" placeholder="${esc(f.ph)}" value="${esc(v)}"></label>`
  }
  const f = Object.fromEntries(FIELDS.map((x) => [x.id, x])) as Record<string, (typeof FIELDS)[number]>
  return `<div class="mkl-sheet" role="dialog" aria-modal="true" aria-label="Ubah info campaign">
    <div class="mkl-sheet-head"><h2>Ubah info campaign</h2><button type="button" class="mkl-sheet-x" data-act="close-dialog" aria-label="Tutup">${ic('x', 18)}</button></div>
    <form class="mk-form" id="meta-form" novalidate>
      <p class="mk-form-hint">Buat <b>${esc(name)}</b>. Isian disimpan di HP ini aja, nggak mengubah sheet. Kosongin kalau belum tahu.</p>
      ${fieldHtml(f['fm-cpm'])}
      ${fieldHtml(f['fm-tarif'])}
      <div class="mk-field-row">${fieldHtml(f['fm-min'])}${fieldHtml(f['fm-max'])}</div>
      <div class="mk-field-row">${fieldHtml(f['fm-platform'])}${fieldHtml(f['fm-kategori'])}</div>
      <div class="mk-field-row">${fieldHtml(f['fm-bayar'])}${fieldHtml(f['fm-deadline'])}</div>
      ${fieldHtml(f['fm-catatan'])}
      ${fieldHtml(f['fm-sumber'])}
      <p class="mk-form-error" id="meta-err" role="alert" hidden></p>
      <div class="mkl-sheet-actions">
        <button type="submit" class="mk-btn mk-btn-primary">Simpan</button>
        <button type="button" class="mk-btn mk-btn-outline" data-act="close-dialog">Batal</button>
        ${hasOverride(name) ? '<button type="button" class="mk-text-btn mk-text-btn-danger" data-act="reset-meta">Hapus isian ini</button>' : ''}
      </div>
    </form>
  </div>`
}

function renderOverlay(): void {
  const host = overlayEl()
  if (!host) return
  const d = state.dialog
  if (!d) {
    host.innerHTML = ''
    host.classList.remove('is-open')
    document.documentElement.classList.remove('mkl-lock')
    return
  }
  host.className = 'mkl-overlay is-open'
  host.innerHTML = d.kind === 'info' ? infoSheetHtml() : d.kind === 'install' ? installSheetHtml() : editSheetHtml(d.name)
  document.documentElement.classList.add('mkl-lock')
  if (d.kind === 'edit') {
    const first = document.getElementById('fm-cpm') as HTMLInputElement | null
    if (first) first.focus({ preventScroll: true })
  }
}

function openDialog(d: Dialog): void {
  state.dialog = d
  renderOverlay()
}

function closeDialog(): void {
  state.dialog = null
  renderOverlay()
}

function submitMetaForm(): void {
  const d = state.dialog
  if (!d || d.kind !== 'edit') return
  const read = (id: string): string => ((document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? '').trim()
  const errEl = document.getElementById('meta-err') as HTMLElement | null
  const showErr = (msg: string): void => {
    if (errEl) {
      errEl.textContent = msg
      errEl.hidden = false
    }
  }
  const nums: Record<string, number | null> = {}
  const numFields: Array<[string, string, string]> = [
    ['fm-cpm', 'CPM', 'cpm'],
    ['fm-min', 'Minimal claim', 'minClaim'],
    ['fm-max', 'Maksimal claim', 'maxClaim'],
  ]
  for (const [id, label, key] of numFields) {
    const raw = read(id)
    if (!raw) {
      nums[key] = null
      continue
    }
    const n = parseNumInput(raw)
    if (n === null) {
      showErr(`Angka ${label} belum bener. Isi angka aja, misal 6000 atau 5.000.`)
      const el = document.getElementById(id) as HTMLInputElement | null
      if (el) el.focus()
      return
    }
    nums[key] = n
  }
  const meta = metaFrom({
    cpm: nums.cpm,
    tarif: read('fm-tarif') || null,
    minClaim: nums.minClaim,
    maxClaim: nums.maxClaim,
    platform: read('fm-platform') || null,
    kategori: read('fm-kategori') || null,
    pembayaran: read('fm-bayar') || null,
    deadline: read('fm-deadline') || null,
    catatan: read('fm-catatan') || null,
    sumber: read('fm-sumber') || null,
  })
  // simpan pakai nama campaign yang persis seperti di sheet
  const old = overrideKey(d.name)
  if (old && old !== d.name) delete ovMeta[old]
  ovMeta[d.name] = meta
  saveOverrides()
  closeDialog()
  renderHeader()
  renderView()
  toast('Info campaign disimpan di HP ini')
}

// ---------- pasang aplikasi (PWA) ----------

function isStandalone(): boolean {
  const mm = (q: string): boolean => {
    try {
      return window.matchMedia(q).matches
    } catch {
      return false
    }
  }
  return mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || (navigator as any).standalone === true
}

async function startInstall(): Promise<void> {
  const evt = state.deferred
  if (!evt) {
    openDialog({ kind: 'install' })
    return
  }
  state.deferred = null
  let accepted = false
  try {
    evt.prompt()
    const choice = await evt.userChoice
    accepted = Boolean(choice && choice.outcome === 'accepted')
  } catch {
    /* prompt gagal → kasih instruksi manual */
  }
  if (accepted) toast('Lagi dipasang… cek layar utama')
  renderHeader()
  renderView()
  if (!accepted && !state.installed) openDialog({ kind: 'install' })
}

function setupInstall(): void {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault()
    state.deferred = e
    renderHeader()
  })
  window.addEventListener('appinstalled', () => {
    state.deferred = null
    state.installed = true
    state.hintDismissed = true
    try {
      localStorage.setItem(HINT_KEY, '1')
    } catch {
      /* abaikan */
    }
    renderHeader()
    renderView()
    toast('Motion Klip udah terpasang di HP')
  })
  try {
    const mq = window.matchMedia('(display-mode: standalone)')
    const onChange = (): void => {
      const now = isStandalone()
      if (now !== state.installed) {
        state.installed = now
        renderHeader()
        renderView()
      }
    }
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange)
    else if (typeof (mq as any).addListener === 'function') (mq as any).addListener(onChange)
  } catch {
    /* abaikan */
  }
}

// ---------- routing ----------

function readRoute(): void {
  const h = location.hash.replace(/^#\/?/, '')
  const i = h.indexOf('/')
  const tabRaw = i === -1 ? h : h.slice(0, i)
  const nameRaw = i === -1 ? '' : h.slice(i + 1)
  state.kirim = tabRaw === 'kirim'
  state.tab = tabRaw === 'ugc' ? 'ugc' : tabRaw === 'clipper' ? 'clipper' : state.tab
  if (state.kirim) {
    state.detail = null
    return
  }
  let name: string | null = null
  if (nameRaw) {
    try {
      name = decodeURIComponent(nameRaw)
    } catch {
      name = nameRaw
    }
  }
  state.detail = name
}

function routeHash(tab: TabKey, name: string | null): string {
  return `#/${tab}${name ? '/' + encodeURIComponent(name) : ''}`
}

function navigate(tab: TabKey, name: string | null): void {
  if (state.detail) state.showAll = false
  const target = routeHash(tab, name)
  if (location.hash === target) onRoute()
  else location.hash = target
}

function onRoute(): void {
  readRoute()
  state.showAll = false
  renderView()
  window.scrollTo(0, 0)
}

// ---------- toast ----------

function toast(msg: string): void {
  const el = document.getElementById('toast')
  if (!el) return
  el.textContent = msg
  el.classList.add('is-show')
  window.clearTimeout(state.toastTimer)
  state.toastTimer = window.setTimeout(() => el.classList.remove('is-show'), 2400)
}

// ---------- event ----------

function onClick(e: MouseEvent): void {
  const target = e.target as Element | null
  const host = overlayEl()
  if (host && host.classList.contains('is-open') && target === host) {
    closeDialog()
    return
  }
  const t = target && target.closest ? (target.closest('[data-act]') as HTMLElement | null) : null
  if (!t) return
  const act = t.dataset.act ?? ''
  switch (act) {
    case 'refresh':
      void refresh(true)
      break
    case 'info':
      openDialog({ kind: 'info' })
      break
    case 'install':
      void startInstall()
      break
    case 'dismiss-install':
      state.hintDismissed = true
      try {
        localStorage.setItem(HINT_KEY, '1')
      } catch {
        /* abaikan */
      }
      renderView()
      break
    case 'open':
      if (t.dataset.name) navigate(t.dataset.tab === 'ugc' ? 'ugc' : 'clipper', t.dataset.name)
      break
    case 'back':
      navigate(state.tab, null)
      break
    case 'switch-tab': {
      const tab: TabKey = t.dataset.tab === 'ugc' ? 'ugc' : 'clipper'
      if (tab !== state.tab || state.detail) {
        state.q = ''
        state.cpmOnly = false
      }
      navigate(tab, null)
      break
    }
    case 'sort': {
      const s = t.dataset.sort as SortKey
      if (s && s !== state.sort) {
        state.sort = s
        renderView()
      }
      break
    }
    case 'toggle-cpm':
      state.cpmOnly = !state.cpmOnly
      renderView()
      break
    case 'clear-q': {
      state.q = ''
      const input = document.getElementById('q') as HTMLInputElement | null
      if (input) {
        input.value = ''
        updateListRegion()
        input.focus()
      }
      break
    }
    case 'reset-filter':
      state.q = ''
      state.cpmOnly = false
      renderView()
      break
    case 'more-people':
      state.showAll = true
      renderView()
      break
    case 'less-people':
      state.showAll = false
      renderView()
      break
    case 'edit-meta':
      if (t.dataset.name) openDialog({ kind: 'edit', name: t.dataset.name })
      break
    case 'close-dialog':
      closeDialog()
      break
    case 'kirim-open':
      location.hash = '#/kirim'
      break
    case 'kirim-back':
      navigate(state.tab, null)
      break
    case 'kp-parse':
      applyKirimText()
      break
    case 'kp-use': {
      const i = Number(t.dataset.i)
      const b = kirim.blocks[i]
      if (b && t.dataset.name) {
        b.query = t.dataset.name
        renderView()
        const inp = document.getElementById(`kp-${i}`) as HTMLInputElement | null
        if (inp) inp.focus()
      }
      break
    }
    case 'kp-save':
      saveKirimBlock(Number(t.dataset.i))
      break
    case 'kp-clear':
      kirim.blocks = []
      kirim.text = ''
      kirim.note = ''
      kirim.error = ''
      renderView()
      break
    case 'reset-meta': {
      const d = state.dialog
      if (d && d.kind === 'edit') {
        const k = overrideKey(d.name)
        if (k) delete ovMeta[k]
        saveOverrides()
        closeDialog()
        renderView()
        toast('Isian dihapus, balik ke info bawaan')
      }
      break
    }
    default:
      break
  }
}

function onInput(e: Event): void {
  const t = e.target as HTMLInputElement | null
  if (t && t.id === 'kirim-text') {
    kirim.text = t.value
    return
  }
  if (t && t.dataset && t.dataset.kirimPick !== undefined) {
    const i = Number(t.dataset.kirimPick)
    const b = kirim.blocks[i]
    if (b) {
      b.query = t.value
      updateKirimPick(i)
    }
    return
  }
  if (t && t.id === 'q') {
    state.q = t.value
    updateListRegion()
    const cs = document.getElementById('clear-slot')
    if (cs) cs.innerHTML = state.q ? `<button type="button" class="mk-search-clear" data-act="clear-q" aria-label="Hapus pencarian">${ic('x', 14)}</button>` : ''
  }
}

function onSubmit(e: Event): void {
  const f = e.target as HTMLFormElement | null
  if (f && f.id === 'meta-form') {
    e.preventDefault()
    submitMetaForm()
  }
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && state.dialog) closeDialog()
}

function onChange(e: Event): void {
  const t = e.target as HTMLInputElement | null
  if (t && t.id === 'kirim-file') {
    const f = t.files && t.files[0] ? t.files[0] : null
    t.value = ''
    void handleScreenshot(f)
  }
}

function bindEvents(): void {
  document.addEventListener('click', onClick)
  document.addEventListener('input', onInput)
  document.addEventListener('change', onChange)
  document.addEventListener('submit', onSubmit)
  document.addEventListener('keydown', onKey)
  window.addEventListener('hashchange', onRoute)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.data && !state.loading) {
      if (Date.now() - lastAttempt > REOPEN_REFRESH_MS) void refresh(false)
    }
  })
  window.addEventListener('online', () => {
    if (state.error && !state.loading && Date.now() - lastAttempt > 10_000) void refresh(false)
  })
}

// ---------- tema & service worker ----------

function applyTheme(): void {
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const set = (): void => document.documentElement.classList.toggle('dark', mq.matches)
    set()
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', set)
    else if (typeof (mq as any).addListener === 'function') (mq as any).addListener(set)
  } catch {
    /* abaikan */
  }
}

function registerSW(): void {
  if (!('serviceWorker' in navigator)) return
  const doReg = (): void => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
      console.warn('[Motion Klip] service worker gagal daftar:', err)
    })
  }
  if (document.readyState === 'complete') doReg()
  else window.addEventListener('load', doReg, { once: true })
}

// ---------- mulai ----------

async function init(): Promise<void> {
  applyTheme()
  state.installed = isStandalone()
  try {
    state.hintDismissed = localStorage.getItem(HINT_KEY) === '1'
  } catch {
    state.hintDismissed = false
  }
  loadOverrides()
  buildSeed()
  readRoute()

  const cached = readCache()
  if (cached) {
    state.data = toData(cached)
    state.origin = 'cache'
    state.fetchedAt = cached.t
  }

  mountChrome()
  bindEvents()
  setupInstall()
  registerSW()

  const age = Date.now() - state.fetchedAt
  const need = !cached || age > MIN_REFRESH_GAP_MS
  let p: Promise<void> | null = null
  if (need) p = refresh(false)
  renderAll()
  if (p) await p
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void init())
else void init()
