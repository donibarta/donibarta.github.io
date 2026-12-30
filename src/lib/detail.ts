// Akumulator daftar submitter per campaign (nomor 1, 2, 3, ...) dari baris mentah sheet.
//
// Aturan sama dengan parse.ts:
// - 1 baris = 1 kiriman dari 1 orang (nama Discord di kolom D).
// - views dihitung = semua views kiriman yang TIDAK ditolak.
// - Urutan daftar: aktivitas paling baru (nomor baris terbesar) di atas.

import { parseLinksCell, normalizeStatus, type RawRow } from './parse'

// [nama tampil, kiriman, link, views dihitung, views ditolak, baris terakhir, status terakhir, jumlah approve,
//  views tiap link yang dihitung (bukan ditolak), views tiap link yang ditolak]
// Dua array terakhir dipakai buat batas maks claim: tiap link dihitung min(views, maks claim).
export type PersonRow = [string, number, number, number, number, number, string, number, number[], number[]]

export interface DetailAcc {
  add(rr: RawRow): void
  finish(): Record<string, PersonRow[]>
}

// kode huruf status biar hemat tempat di cache
const STATUS_CODE: Record<string, string> = {
  APPROVE: 'A',
  'SUDAH MASUK LIST PO': 'L',
  'SEDANG DITINJAU': 'T',
  LAINNYA: 'O',
  DITOLAK: 'R',
}

export function personStatusLabel(code: string): string {
  switch (code) {
    case 'A':
      return 'APPROVE'
    case 'L':
      return 'Sudah masuk list PO'
    case 'T':
      return 'Sedang ditinjau'
    case 'R':
      return 'Ditolak'
    default:
      return 'Tanpa status'
  }
}

// kelas warna tag (lihat .mk-tag di styles.css)
export function personStatusTone(code: string): string {
  switch (code) {
    case 'A':
      return 'is-green'
    case 'L':
      return 'is-violet'
    case 'T':
      return 'is-amber'
    case 'R':
      return 'is-red'
    default:
      return 'is-slate'
  }
}

function cleanName(raw: string): string {
  return String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function createDetailAcc(): DetailAcc {
  const byCampaign = new Map<string, Map<string, PersonRow>>()

  return {
    add(rr) {
      if (!rr || !rr.campaign) return
      const display = cleanName(rr.discord)
      const key = display.toLowerCase()
      if (!key) return // kiriman tanpa nama Discord tidak masuk daftar orang
      let people = byCampaign.get(rr.campaign)
      if (!people) {
        people = new Map<string, PersonRow>()
        byCampaign.set(rr.campaign, people)
      }
      let p = people.get(key)
      if (!p) {
        p = [display, 0, 0, 0, 0, rr.idx, 'O', 0, [], []]
        people.set(key, p)
      }
      const { links, extraViews } = parseLinksCell(rr.linkCell)
      let views = extraViews
      for (const l of links) views += l.views
      const code = STATUS_CODE[normalizeStatus(rr.status)] ?? 'O'

      p[1] += 1 // kiriman
      p[2] += links.length // link
      if (code === 'R') {
        p[4] += views // ditolak
        for (const l of links) if (l.views > 0) p[9].push(l.views)
        if (extraViews > 0) p[9].push(extraViews)
      } else {
        p[3] += views // dihitung
        for (const l of links) if (l.views > 0) p[8].push(l.views)
        if (extraViews > 0) p[8].push(extraViews)
      }
      if (rr.idx >= p[5]) {
        p[5] = rr.idx
        p[6] = code // status kiriman paling baru
      }
      if (code === 'A') p[7] += 1
    },
    finish() {
      const out: Record<string, PersonRow[]> = {}
      for (const [campaign, people] of byCampaign) {
        const list = Array.from(people.values())
        list.sort((a, b) => b[5] - a[5] || b[3] - a[3] || a[0].localeCompare(b[0], 'id'))
        out[campaign] = list
      }
      return out
    },
  }
}
