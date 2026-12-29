# Catatan: API Client dan Hierarki Error

Dokumen ini menjelaskan dua modul inti dari starter ini: `src/api/client.js`
(HTTP client tanpa dependensi) dan `src/errors.js` (hierarki error dengan kode
mesin yang stabil). Semua fitur di bawah adalah perilaku nyata dari kode,
bukan rencana.

## ApiClient

`ApiClient` membungkus `fetch` global dengan beberapa lapisan keamanan:

| Fitur | Perilaku nyata | Default |
| ----- | -------------- | ------- |
| Base URL | `baseUrl` wajib; trailing slash dipangkas | — |
| Timeout | `AbortController` per request + komposisi `signal` pemanggil | `10000` ms |
| Retry | Ulangi status `429`, `408`, dan `5xx` (juga error jaringan) | `2` kali |
| Backoff | Eksponensial + jitter setengah (`half + half * random`) | base `200` ms, max `10000` ms |
| `Retry-After` | Dihormati: detik (`120`) atau HTTP-date | — |
| Parse | `json` (default), `text`, atau `response` | `json` |
| Injectable | `fetchImpl`, `sleep`, `jitter` untuk test deterministik | `fetch`, timer |

`isRetryableStatus(status)` mengembalikan `true` untuk `429`, `408`, dan `500-599`.
`backoffDelay(attempt)` memakai rumus `min(maxMs, baseMs * 2**attempt)`.

Contoh pemakaian:

```js
import { ApiClient } from './src/api/client.js';

const api = new ApiClient({
  baseUrl: 'http://localhost:3000',
  timeoutMs: 5000,
  maxRetries: 3,
});

const item = await api.get('/items/1');
await api.post('/items', { name: 'contoh' });
```

Setiap endpoint juga tersedia sebagai helper: `get`, `post`, `put`, `patch`,
`delete`. Resource dengan status `204` atau body kosong mengembalikan
`undefined`.

## Hierarki error

Semua error mewarisi `AppError` yang membawa `code` (machine-readable) dan
`status` (padanan HTTP), sehingga handler tidak perlu mencocokkan string pesan.

| Kelas | `code` | `status` | Dipakai saat |
| ----- | ------ | --------: | ------------ |
| `AppError` | `APP_ERROR` | 500 | Dasar; juga untuk `NETWORK_ERROR` / `INVALID_JSON` (502) |
| `ValidationError` | `VALIDATION_ERROR` | 400 | Input pengguna tidak valid |
| `RateLimitError` | `RATE_LIMITED` | 429 | Upstream membalas 429; menyimpan `retryAfter` (detik) |
| `TimeoutError` | `TIMEOUT` | 504 | Request melewati `timeoutMs` |
| `ConfigError` | `CONFIG_ERROR` | 500 | `.env` hilang atau salah format |
| `HttpError` | `HTTP_<status>` | status asli | Respons non-2xx setelah retry habis |

Semua error menyediakan `toJSON()` yang aman untuk log (tanpa nilai rahasia).
`RateLimitError.toJSON()` menambahkan `retryAfter` bila ada.

## Alur retry singkat

```
request() ──► fetch + timeout
   │              │
   │         error jaringan? ──► sleep(backoff) ──► ulangi (sampai maxRetries)
   │              │
   │         status 429/408/5xx? ──► pakai Retry-After atau backoff ──► ulangi
   │              │
   └──────────► sukses? ──► parse JSON/text/response
                   │
                  non-2xx ──► HttpError / RateLimitError
```

## Checklist integrasi

- [ ] `baseUrl` diset dari env `API_BASE_URL`, bukan hard-coded.
- [ ] `timeoutMs` cukup kecil agar webhook tidak menggantung (mis. 5000 ms).
- [ ] `maxRetries` tidak berlebihan; default 2 biasanya cukup.
- [ ] `fetchImpl`/`sleep`/`jitter` di-inject di test agar cepat dan stabil.
- [ ] Tangani `RateLimitError.retryAfter` bila upstream membalas 429.
- [ ] Log error memakai `toJSON()` agar `code` dan `status` ikut tercatat.
- [ ] Jalankan `node --test` untuk memastikan perilaku retry/timeout tidak
      berubah saat modifikasi.
