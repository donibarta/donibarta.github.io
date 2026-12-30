# Motion Klip Live

Aplikasi web (PWA) buat mantau campaign **Motion Klip** langsung dari Google Sheet
"MotionKlip Submit" — cuma membaca, nggak pernah mengubah sheet.

Dibuka di: https://donibarta.github.io/

## Fitur

- Daftar campaign CLIPPER & UGC: CPM, min claim, maks claim, jumlah submitter/link, views, potensi anggaran.
- Detail campaign: rincian status, info campaign, dan **daftar submitter bernomor** (urut paling baru submit).
- Potensi anggaran = views dihitung ÷ 1.000 × CPM (kalau CPM kosong tapi ada tarif paket, CPM dihitung dari tarif).
- Bisa dipasang ke layar utama (PWA): manifest, ikon, service worker, dan tetap kebuka saat offline pakai salinan terakhir.
- Data diambil on-demand: saat aplikasi dibuka (kalau salinan > 45 detik), saat dibuka lagi setelah 2 menit, atau saat tombol Segarkan ditekan. Nggak ada tarik data otomatis di latar belakang.

## Struktur

| Path | Isi |
| --- | --- |
| `index.html`, `app.js`, `styles.css` | Aplikasi (app.js & styles.css hasil build) |
| `manifest.webmanifest`, `sw.js` | PWA: manifest + service worker (cache shell) |
| `icons/` | Ikon PWA (dibuat otomatis oleh workflow dari `scripts/make_icons.py`) |
| `data/meta.json` | Info campaign dari announcement Discord (CPM, tarif, min/maks claim, dll) |
| `src/` | Sumber: `app.ts`, `lib/*.ts`, `styles.base.css`, `styles.app.css` |
| `.github/workflows/icons.yml` | Render ikon tiap `scripts/make_icons.py` berubah |

## Build ulang

```bash
npx esbuild src/app.ts --bundle --format=iife --target=es2019 --minify --outfile=app.js
cat src/styles.base.css src/styles.app.css > styles.css
python3 scripts/make_icons.py icons
```

## Sumber data

Google Sheet: https://docs.google.com/spreadsheets/d/19B-rZS_wt71NF8z6ihnuVrS--V1qaC1ScCvqqw41yl0/edit
(tab CLIPPER, UGC, SISA BUDGET lewat endpoint gviz CSV publik, di-fetch langsung dari browser).
