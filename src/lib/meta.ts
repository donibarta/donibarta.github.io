// Info campaign (CPM, tarif, min/maks claim, dll).
// Sumber: CAMPAIGN_INFO di config.ts + isian manual yang tersimpan di backend Space.

export interface CampaignMeta {
  cpm: number | null
  tarif: string | null
  minClaim: number | null
  maxClaim: number | null
  platform: string | null
  kategori: string | null
  pembayaran: string | null
  deadline: string | null
  catatan: string | null
  sumber: string | null
}

export interface MetaOverride extends CampaignMeta {
  campaignName: string
  updatedAt: string | null
  updatedBy?: string | null
}

export function emptyMeta(): CampaignMeta {
  return {
    cpm: null,
    tarif: null,
    minClaim: null,
    maxClaim: null,
    platform: null,
    kategori: null,
    pembayaran: null,
    deadline: null,
    catatan: null,
    sumber: null,
  }
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export function metaFrom(src: Partial<CampaignMeta>): CampaignMeta {
  return {
    cpm: numOrNull(src.cpm),
    tarif: strOrNull(src.tarif),
    minClaim: numOrNull(src.minClaim),
    maxClaim: numOrNull(src.maxClaim),
    platform: strOrNull(src.platform),
    kategori: strOrNull(src.kategori),
    pembayaran: strOrNull(src.pembayaran),
    deadline: strOrNull(src.deadline),
    catatan: strOrNull(src.catatan),
    sumber: strOrNull(src.sumber),
  }
}

// Info bawaan (config.ts -> CAMPAIGN_INFO) dulu, lalu timpa dengan isian manual dari backend.
export function buildMetaMap(
  overrides?: MetaOverride[] | null,
  seed?: Array<Partial<CampaignMeta> & { campaignName: string }> | null,
): Record<string, CampaignMeta> {
  const map: Record<string, CampaignMeta> = {}
  for (const s of seed ?? []) map[s.campaignName] = metaFrom(s)
  if (Array.isArray(overrides)) {
    for (const o of overrides) {
      if (!o || typeof o.campaignName !== 'string' || !o.campaignName) continue
      map[o.campaignName] = metaFrom(o)
    }
  }
  return map
}

export function metaHasData(meta: CampaignMeta | undefined | null): boolean {
  if (!meta) return false
  return Boolean(
    meta.cpm !== null ||
      meta.tarif ||
      meta.minClaim !== null ||
      meta.maxClaim !== null ||
      meta.platform ||
      meta.kategori ||
      meta.pembayaran ||
      meta.deadline ||
      meta.catatan ||
      meta.sumber,
  )
}
