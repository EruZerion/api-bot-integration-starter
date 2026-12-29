# Catatan Token Bucket untuk Rate Limit

`src/api/rateLimit.js` berisi `TokenBucket`: pembatas laju sederhana tanpa
dependensi yang dipakai sebelum memanggil API. Dokumen ini merangkum
perilakunya, contoh pemakaian, dan cara mengujinya.

## Konsep

Bucket menyimpan paling banyak `capacity` token dan terisi terus-menerus
sebesar `refillPerSecond` token per detik. Setiap request mengonsumsi `cost`
token (default `1`).

```text
tokens(t) = min(capacity, tokens(t0) + (t - t0) / 1000 * refillPerSecond)
```

- Selama token masih ada, request langsung lolos (burst sampai `capacity`).
- Setelah habis, request berikutnya menunggu sampai token terkumpul.
- Rata-rata laju jangka panjang dibatasi `refillPerSecond`, sedangkan lonjakan
  sesaat dibatasi `capacity`.

## API `TokenBucket`

```js
import { TokenBucket } from './src/api/rateLimit.js';

const bucket = new TokenBucket({ capacity: 5, refillPerSecond: 2 });
```

Opsi konstruktor:

| Opsi | Default | Keterangan |
| --- | ---: | --- |
| `capacity` | `10` | Jumlah token maksimum (ukuran burst); harus `> 0` |
| `refillPerSecond` | `1` | Token yang ditambahkan per detik; harus `>= 0` |
| `initialTokens` | `capacity` | Token awal |
| `now` | `() => Date.now()` | Jam dalam milidetik (bisa diganti untuk tes) |
| `sleep` | `setTimeout` berbasis Promise | Penunda (bisa diganti untuk tes) |

Metode dan properti:

| Anggota | Fungsi |
| --- | --- |
| `get available` | Mengisi ulang sesuai waktu berjalan lalu mengembalikan jumlah token |
| `tryTake(cost = 1)` | Mengambil token tanpa menunggu; `true` bila berhasil, `false` bila tidak |
| `waitTimeMs(cost = 1)` | Milidetik sampai `cost` token tersedia (`0` bila sudah ada, `Infinity` bila tidak mungkin) |
| `acquire(cost = 1)` | Async: menunggu sampai token tersedia; mengembalikan total milidetik yang ditunggu |
| `reset()` | Mengisi bucket penuh dan menyetel ulang waktu refill |

`capacity` yang tidak valid (`<= 0`), `refillPerSecond` negatif, dan `cost <= 0`
pada `tryTake` memunculkan `RangeError`.

## Contoh nyata

Skrip berikut memakai jam palsu supaya keluarannya deterministik (jam maju
setiap kali `sleep` dipanggil). Simpan sebagai file `.mjs` atau jalankan sebagai
ESM (misalnya `node --input-type=module`) dari root repo, karena contoh memakai
`await` tingkat atas:

```js
import { TokenBucket } from './src/api/rateLimit.js';

let t = 0;
const sleeps = [];
const now = () => t;
const sleep = async (ms) => { sleeps.push(ms); t += ms; };

const bucket = new TokenBucket({ capacity: 3, refillPerSecond: 2, now, sleep });

console.log('awal available =', bucket.available);
console.log('tryTake(2) =', bucket.tryTake(2), '-> available =', bucket.available);
console.log('tryTake(2) =', bucket.tryTake(2));
console.log('waitTimeMs(2) =', bucket.waitTimeMs(2));

const waited = await bucket.acquire(2);
console.log('acquire(2) menunggu', waited, 'ms; sleeps =', JSON.stringify(sleeps));
console.log('available setelah acquire =', bucket.available);

t += 10_000;
console.log('setelah 10 detik available =', bucket.available, '(dibatasi capacity)');
```

Keluaran (dijalankan dengan Node 22):

```text
awal available = 3
tryTake(2) = true -> available = 1
tryTake(2) = false
waitTimeMs(2) = 500
acquire(2) menunggu 500 ms; sleeps = [500]
available setelah acquire = 0
setelah 10 detik available = 3 (dibatasi capacity)
```

Penjelasannya: setelah `tryTake(2)`, tersisa 1 token. Butuh 1 token lagi untuk
`cost = 2`; dengan refill 2 token/detik itu berarti 500 ms. `acquire(2)`
tidur 500 ms lalu berhasil.

## Detail perilaku

- `available` selalu mengisi ulang dulu, jadi nilainya mengikuti waktu nyata
  saat diakses.
- `tryTake` memakai toleransi kecil (`1e-9`) agar pembulatan floating point
  tidak menolak token yang sebenarnya pas.
- `waitTimeMs` mengembalikan `Infinity` bila `cost` melebihi `capacity` atau
  bila `refillPerSecond === 0` dan token tidak cukup.
- `acquire` menunggu minimal 1 ms per putaran (`Math.max(wait, 1)`) untuk
  menghindari loop tanpa kemajuan, dan melempar `RangeError` bila permintaan
  tidak mungkin dipenuhi.
- Contoh kasus mustahil (capacity 3): `waitTimeMs(5)` mengembalikan `Infinity`;
  pada bucket `refillPerSecond: 0` tanpa token, `waitTimeMs(1)` juga `Infinity`.

## Pola integrasi dengan `ApiClient`

```js
import { ApiClient, TokenBucket } from './src/index.js';

const api = new ApiClient({ baseUrl: 'http://localhost:3000', timeoutMs: 5000, maxRetries: 2 });
const bucket = new TokenBucket({ capacity: 5, refillPerSecond: 2 });

await bucket.acquire();          // tunggu izin sebelum request
const users = await api.get('/users', { query: { page: 1 } });
```

Rate limiter ini mengatur laju keluar; untuk respons `429` dari server,
`ApiClient` menangani retry dan `Retry-After` (lihat README bagian
"API client usage").

## Menguji dengan jam palsu

Pola yang dipakai `tests/rateLimit.test.js`:

```js
function fakeClock(start = 0) {
  let t = start;
  const sleeps = [];
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
    sleeps,
    sleep: async (ms) => { sleeps.push(ms); t += ms; },
  };
}
```

```bash
node --test tests/rateLimit.test.js
```

Suite tersebut mencakup: batas burst, refill yang berhenti di `capacity`,
`acquire` yang menunggu tepat selama yang dibutuhkan, `cost` melebihi
`capacity`, `refillPerSecond: 0`, `reset`, serta validasi argumen.

## Checklist kontributor

- [ ] Jam dan `sleep` selalu disuntikkan di tes (jangan pakai waktu nyata).
- [ ] Perubahan perilaku dilengkapi kasus tes di `tests/rateLimit.test.js`.
- [ ] Jalankan `node --test` sebelum commit.
- [ ] Jangan menambah dependensi; modul ini murni `node:*`.
- [ ] Contoh di dokumen ini dijalankan ulang bila `rateLimit.js` berubah.
