/*
 * Motion Klip Live — service worker.
 * - Shell aplikasi (HTML, CSS, JS, ikon, info campaign) disimpan di cache
 *   supaya aplikasi tetap kebuka walau offline.
 * - Mesin baca screenshot (folder ocr/, ~6 MB) disimpan terpisah saat pertama
 *   kali dipakai, jadi kunjungan berikutnya nggak ngunduh ulang.
 * - Data sheet TIDAK pernah di-cache di sini: permintaan ke Google Sheet
 *   dibiarkan lewat langsung, dan aplikasi yang nyimpan salinan terakhir
 *   di localStorage serta ngatur kapan data ditarik ulang.
 */
const VERSION = 'mkl-shell-v2';
const RUNTIME = 'mkl-runtime-v1';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './data/meta.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => (k.indexOf('mkl-shell-') === 0 && k !== VERSION) || (k.indexOf('mkl-runtime-') === 0 && k !== RUNTIME))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Cuma urus origin sendiri. Google Sheet (docs.google.com) dsb. lewat apa adanya.
  if (url.origin !== self.location.origin) return;

  // Buka halaman: coba jaringan dulu biar dapat versi terbaru, kalau gagal pakai shell tersimpan.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put('./index.html', copy));
          }
          return res;
        })
        .catch(() =>
          caches.match('./index.html').then((hit) => hit || caches.match('./'))
        )
    );
    return;
  }

  // Mesin baca screenshot (ocr/): simpan sekali, pakai terus.
  if (url.pathname.indexOf('/ocr/') !== -1) {
    event.respondWith(
      caches.open(RUNTIME).then((cache) =>
        cache.match(req, { ignoreSearch: true }).then((hit) => {
          if (hit) return hit;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // Aset lain: pakai yang tersimpan dulu (langsung kebuka), sambil ambil versi baru di belakang.
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const fresh = fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fresh;
    })
  );
});
