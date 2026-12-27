# Catatan: Verifikasi Tanda Tangan Webhook

Dokumen ini menjelaskan cara `src/webhook/server.js` menerima dan memverifikasi
request, serta kode status yang dipakai. Rujukan utamanya adalah fungsi
`signPayload`, `verifySignature`, `readBody`, dan `createWebhookServer`.

## Alur Pipeline

```
raw body  ->  HMAC-SHA256 signature check  ->  JSON parse  ->  route dispatch
```

Body selalu dibaca **sebagai byte mentah** lebih dulu. Tanda tangan dihitung
atas byte persis yang dikirim, bukan atas JSON yang di-parse lalu diserialisasi
ulang, karena keduanya bisa berbeda (spasi, urutan kunci, encoding).

## Format Tanda Tangan

- Header default: `x-signature-256` (dapat diganti lewat `signatureHeader`).
- Nilai yang diterima: `sha256=<hex>` atau `<hex>` polos.
- Hex harus tepat **64 karakter** (SHA-256 = 32 byte).
- Perbandingan memakai `crypto.timingSafeEqual` untuk menahan serangan waktu.

```js
import { signPayload, verifySignature } from './src/webhook/server.js';

const raw = JSON.stringify({ userId: 'u_001', message: '!ping' });
const signature = signPayload(process.env.WEBHOOK_SECRET, raw); // "sha256=<hex>"

verifySignature({ secret: process.env.WEBHOOK_SECRET, rawBody: raw, signature });
// true
```

`verifySignature` tidak pernah melempar error: tanda tangan kosong, format
salah, atau panjang digest tidak cocok semuanya menghasilkan `false`.

## Kode Status Respons

| Status | Penyebab | Sumber di kode |
| --- | --- | --- |
| 401 | Tanda tangan tidak valid atau tidak ada | verifikasi `requireSignature && !route.public` |
| 400 | Body bukan JSON valid saat di-parse | `JSON.parse` gagal |
| 404 | Path tidak terdaftar | tidak ada route untuk path |
| 405 | Path ada, method salah (header `Allow` disertakan) | path cocok, method tidak |
| 413 | Body melebihi `maxBodyBytes` (default 1.000.000 byte) | `readBody` melempar `PAYLOAD_TOO_LARGE` |
| 204 | Handler mengembalikan `undefined` | `sendResult` |
| 200 | Handler mengembalikan string (text/plain) atau objek (JSON) | `sendResult` |
| 500 | Error tak terduga; pesan asli disembunyikan | blok `catch` |

Route dengan `public: true` (mis. `GET /health`) melewati pemeriksaan tanda
tangan. Error turunan `AppError` memakai `status` miliknya untuk menentukan
kode respons.

## Contoh Pendaftaran Route

```js
import { createWebhookServer } from './src/webhook/server.js';

const server = createWebhookServer({
  secret: process.env.WEBHOOK_SECRET,
  routes: {
    'GET /health': { public: true, handler: () => ({ status: 'ok' }) },
    'POST /webhook/chat': async ({ body }) => ({ received: body }),
  },
});
server.listen(3000);
```

## Checklist Pengujian

- [ ] Kirim request tanpa header tanda tangan, pastikan respons `401`.
- [ ] Kirim tanda tangan untuk body berbeda, pastikan tetap `401`.
- [ ] Ubah satu byte body setelah menandatangani, pastikan `401` (bukan lolos).
- [ ] Kirim `content-type: application/json` dengan body rusak, pastikan `400`.
- [ ] Kirim body lebih dari batas ukuran, pastikan `413`.
- [ ] Kirim `GET` ke route `POST`, pastikan `405` dan header `Allow` benar.
- [ ] Pastikan route `public` tetap dapat diakses tanpa tanda tangan.
- [ ] Pastikan `secret` kosong membuat `createWebhookServer` melempar `TypeError`.

## Catatan

- Jangan pernah mencatat nilai `WEBHOOK_SECRET` ke log; gunakan
  `describeConfig` dari `config.js` yang menampilkannya sebagai `[set]`.
- Batas ukuran body dapat dinaikkan lewat opsi `maxBodyBytes` bila diperlukan.
