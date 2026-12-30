// Baca tulisan dari screenshot pengumuman Discord langsung di HP (tanpa server).
// Tesseract.js + data bahasa Indonesia ikut disimpan di app ini (folder ocr/),
// jadi nggak ngandelin CDN pihak ketiga. Gambar diproses dulu di HP:
// dikecilin, diubah ke abu-abu, dibalik kalau mode gelap, kontrasnya direntang.

export type OcrFailCode = 'load' | 'timeout' | 'unsupported' | 'image' | 'engine'

export class OcrFail extends Error {
  code: OcrFailCode
  constructor(code: OcrFailCode, message?: string) {
    super(message || code)
    this.code = code
    this.name = 'OcrFail'
  }
}

export interface OcrProgress {
  label: string
  pct: number
}

export interface OcrResult {
  text: string
  confidence: number
}

const MAX_SIDE = 2000
const TIMEOUT_MS = 180_000

function assetUrl(rel: string): string {
  return new URL(`ocr/${rel}`, document.baseURI).href
}

// ---------- muat script Tesseract (sekali, pas pertama kali dipakai) ----------

let tessScript: Promise<any> | null = null

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = src
    s.async = true
    let done = false
    const timer = window.setTimeout(() => {
      if (done) return
      done = true
      reject(new Error('timeout'))
    }, 30_000)
    s.onload = () => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      resolve()
    }
    s.onerror = () => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      reject(new Error('load'))
    }
    document.head.appendChild(s)
  })
}

function getTess(): Promise<any> {
  const w = window as any
  if (w.Tesseract && typeof w.Tesseract.createWorker === 'function') return Promise.resolve(w.Tesseract)
  if (!tessScript) {
    tessScript = loadScript(assetUrl('tesseract.min.js'))
      .then(() => {
        if (!w.Tesseract || typeof w.Tesseract.createWorker !== 'function') throw new Error('load')
        return w.Tesseract
      })
      .catch((e) => {
        tessScript = null
        throw e
      })
  }
  return tessScript
}

// ---------- siapkan gambar ----------

interface Decoded {
  w: number
  h: number
  paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
  release: () => void
}

async function decode(file: Blob): Promise<Decoded> {
  const anyWin = window as any
  if (typeof anyWin.createImageBitmap === 'function') {
    try {
      const bmp = await anyWin.createImageBitmap(file)
      return {
        w: bmp.width,
        h: bmp.height,
        paint: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
        release: () => {
          try {
            bmp.close()
          } catch {
            /* abaikan */
          }
        },
      }
    } catch {
      // coba cara kedua: <img>
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image()
      im.onload = () => resolve(im)
      im.onerror = () => reject(new OcrFail('image'))
      im.src = url
    })
    return {
      w: img.naturalWidth || img.width,
      h: img.naturalHeight || img.height,
      paint: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      release: () => undefined,
    }
  } catch (e) {
    if (e instanceof OcrFail) throw e
    throw new OcrFail('image')
  } finally {
    // aman: gambar sudah kebaca, URL cuma dipakai saat draw
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000)
  }
}

/** Kecilin + abu-abu + balik kalau gelap + rentang kontras. Hasil: canvas siap baca. */
export async function prepareImage(file: Blob): Promise<HTMLCanvasElement> {
  let src: Decoded
  try {
    src = await decode(file)
  } catch (e) {
    throw e instanceof OcrFail ? e : new OcrFail('image')
  }
  if (!src.w || !src.h) throw new OcrFail('image')

  const scale = Math.min(1, MAX_SIDE / Math.max(src.w, src.h))
  const w = Math.max(1, Math.round(src.w * scale))
  const h = Math.max(1, Math.round(src.h * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null
  if (!ctx) throw new OcrFail('unsupported')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'
  src.paint(ctx, w, h)
  src.release()

  let img: ImageData
  try {
    img = ctx.getImageData(0, 0, w, h)
  } catch {
    throw new OcrFail('image')
  }
  const d = img.data
  let sum = 0
  const n = d.length / 4
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0
    d[i] = d[i + 1] = d[i + 2] = y
    sum += y
  }
  const invert = sum / n < 110 // screenshot mode gelap: teks terang di latar gelap
  let lo = 255
  let hi = 0
  for (let i = 0; i < d.length; i += 4) {
    const v = invert ? 255 - d[i] : d[i]
    d[i] = v
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  const span = hi - lo
  if (span >= 24) {
    const k = 255 / span
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.max(0, Math.min(255, Math.round((d[i] - lo) * k)))
      d[i] = d[i + 1] = d[i + 2] = v
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('blob'))), 'image/png')
    } catch (e) {
      reject(e)
    }
  })
}

// ---------- baca teks ----------

const STATUS_LABEL: Record<string, string> = {
  'loading tesseract core': 'Menyiapkan mesin baca…',
  'initializing tesseract': 'Menyalakan mesin baca…',
  'loading language traineddata': 'Menyiapkan bahasa Indonesia…',
  'loaded language traineddata': 'Bahasa siap…',
  'initializing api': 'Menyiapkan pembaca…',
  'recognizing text': 'Membaca tulisan…',
}

export async function recognizeScreenshot(file: Blob, onProgress?: (p: OcrProgress) => void): Promise<OcrResult> {
  onProgress?.({ label: 'Menyiapkan gambar…', pct: 3 })
  const canvas = await prepareImage(file)

  onProgress?.({ label: 'Menyiapkan mesin baca…', pct: 7 })
  let T: any
  try {
    T = await getTess()
  } catch {
    throw new OcrFail('load')
  }

  let worker: any = null
  let timedOut = false
  const timer = window.setTimeout(() => {
    timedOut = true
    try {
      if (worker) void worker.terminate()
    } catch {
      /* abaikan */
    }
  }, TIMEOUT_MS)

  try {
    let lastPct = 10
    worker = await T.createWorker('ind', 1, {
      workerPath: assetUrl('worker.min.js'),
      corePath: assetUrl('core'),
      langPath: assetUrl('lang'),
      workerBlobURL: false,
      logger: (m: { status?: string; progress?: number }) => {
        const status = String(m?.status ?? '')
        const label = STATUS_LABEL[status]
        if (!label) return
        const prog = typeof m?.progress === 'number' ? Math.max(0, Math.min(1, m.progress)) : 0
        let pct = lastPct
        if (status === 'recognizing text') pct = 55 + Math.round(prog * 44)
        else if (status === 'loading language traineddata') pct = 12 + Math.round(prog * 30)
        else pct = Math.min(54, lastPct + 2)
        lastPct = Math.max(lastPct, pct)
        onProgress?.({ label, pct: lastPct })
      },
      errorHandler: (e: unknown) => {
        try {
          console.warn('[Motion Klip] OCR:', e)
        } catch {
          /* abaikan */
        }
      },
    })
    if (timedOut) throw new OcrFail('timeout')

    const blob = await canvasBlob(canvas)
    onProgress?.({ label: 'Membaca tulisan…', pct: 55 })
    const res = await worker.recognize(blob)
    if (timedOut) throw new OcrFail('timeout')
    const text = String(res?.data?.text ?? '')
    const confidence = Number(res?.data?.confidence)
    return { text, confidence: Number.isFinite(confidence) ? confidence : 0 }
  } catch (e) {
    if (e instanceof OcrFail) throw e
    if (timedOut) throw new OcrFail('timeout')
    const msg = e instanceof Error ? e.message : String(e ?? '')
    if (/Failed to fetch|NetworkError|Load failed|importScripts|network/i.test(msg)) throw new OcrFail('load')
    if (/WebAssembly|memory|RuntimeError|not supported|out of bounds/i.test(msg)) throw new OcrFail('unsupported')
    throw new OcrFail('engine', msg.slice(0, 160))
  } finally {
    window.clearTimeout(timer)
    try {
      if (worker) await worker.terminate()
    } catch {
      /* abaikan */
    }
  }
}
