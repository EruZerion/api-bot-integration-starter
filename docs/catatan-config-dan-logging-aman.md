# Catatan: Konfigurasi dan Logging yang Aman

`src/config.js` dan `src/logger.js` adalah dua modul pertama yang dipakai hampir
setiap program: membaca konfigurasi dari environment dan menulis jejak ke log.
Dokumen ini merangkum perilaku keduanya sesuai kode di repo ini, dengan keluaran
nyata dari skrip pemeriksaan kecil (bukan contoh tebakan).

## 1. `parseEnv` - parser `.env` tanpa dependensi

`parseEnv(text)` mengembalikan objek biasa. Syntaks yang dikenali:

| Bentuk | Contoh | Hasil |
| --- | --- | --- |
| Nilai tanpa kutip | `BOT_PREFIX=!` | `!` |
| Kutip ganda (escape `\n \r \t \\ \"`) | `API_BASE_URL="https://api.example.com/v1"` | `https://api.example.com/v1` |
| Kutip tunggal (literal, tanpa escape) | `WEBHOOK_SECRET='this is literal \n'` | `this is literal \n` (dua karakter `\` dan `n`) |
| Prefiks `export` | `export LOG_LEVEL="debug"` | `debug` |
| Komentar penuh | `# catatan` | dilewati |
| Komentar di ujung nilai tanpa kutip | `PORT=3000 # port server` | `3000` |

Detail yang mudah terlewat:

- Komentar di ujung hanya dipotong untuk nilai **tanpa kutip**, dan hanya bila
  ada spasi sebelum `#` (`value # note`). `KEY=a#b` tetap `a#b`.
- Kunci yang tidak cocok dengan `^[A-Za-z_][A-Za-z0-9_]*$` dilewati diam-diam
  (mis. baris `1INVALID=...`), begitu juga baris tanpa `=`.
- BOM di awal file dibuang dan baris CRLF tetap terurai.

Keluaran nyata dari skrip pemeriksaan:

```text
{"API_BASE_URL":"https://api.example.com/v1","WEBHOOK_SECRET":"this is literal \\n","BOT_PREFIX":"!","LOG_LEVEL":"debug"}
```

(`\\n` pada JSON berarti isi string memang backslash + huruf n.)

## 2. `loadConfig` - prioritas dan validasi

```js
import { loadConfig, describeConfig } from './src/config.js';

const config = loadConfig();            // .env + process.env + default
console.log(describeConfig(config));    // rahasia tampil sebagai "[set]"
```

Urutan prioritas: **`process.env` > isi `.env` > default skema**. Objek hasil
dibekukan (`Object.freeze`), nilai dari file/env selalu string kecuali skema
punya `coerce`.

Untuk tes atau pemakaian khusus, `loadConfig` menerima opsi
`{ envFile, env, schema }`: `envFile: null` melewati `.env`, `env` mengganti
`process.env`, dan `schema` mengganti skema default.

Skema default (`defaultSchema`):

| Kunci | Wajib | Default | Aturan |
| --- | --- | --- | --- |
| `API_BASE_URL` | ya | - | harus URL `http(s)` |
| `WEBHOOK_SECRET` | ya | - | minimal 16 karakter, ditandai `secret` |
| `BOT_PREFIX` | tidak | `!` | - |
| `LOG_LEVEL` | tidak | `info` | `debug`, `info`, `warn`, `error` |
| `LOG_FORMAT` | tidak | `text` | `text` atau `json` |
| `API_TIMEOUT_MS` | tidak | `10000` | angka > 0, di-`coerce` ke `Number` |
| `API_MAX_RETRIES` | tidak | `3` | bilangan bulat >= 0 |
| `PORT` | tidak | `3000` | bilangan bulat 0-65535 |

Bila ada yang salah, `validateConfig` melempar `ConfigError` yang **hanya**
menyebut nama kunci dan aturan yang gagal, bukan nilainya:

```text
ConfigError | CONFIG_ERROR | Invalid configuration - invalid: API_BASE_URL (must be an http(s) URL), WEBHOOK_SECRET (must be at least 16 characters)
details: {"missing":[],"invalid":["API_BASE_URL","WEBHOOK_SECRET"]}
```

Ini disengaja: pesan error sering ikut terkirim ke layar atau layanan log,
jadi nilai konfigurasi tidak boleh masuk ke sana.

`describeConfig(config)` mengganti kunci bertanda `secret` menjadi `[set]` atau
`[unset]`, sisanya `String(value)`:

```text
{ API_BASE_URL: 'https://api.example.com/v1', WEBHOOK_SECRET: '[set]', PORT: '8080' }
typeof PORT = number | frozen = true
```

Perhatikan `PORT` tampil `'8080'` (string) karena `describeConfig` melakukan
`String()`, sedangkan nilai aslinya sudah `number`.

## 3. `createLogger` - level, format, dan peredaksian

```js
import { createLogger } from './src/logger.js';

const log = createLogger({ level: 'info', format: 'json' });
log.info('mulai', { apiKey: 'k-123', retry: 2 });
```

| Level | Nilai | Keterangan |
| --- | ---: | --- |
| `debug` | 10 | paling rinci |
| `info` | 20 | default |
| `warn` | 30 | |
| `error` | 40 | |
| `silent` | 100 | mematikan semua keluaran |

Level di bawah ambang tidak ditulis sama sekali. Pada mode `text`, entri
`warn`/`error` dikirim ke `errorStream` (stderr) dan sisanya ke `stream`
(stdout); pada mode `json` semuanya ke `stream`. Level atau format yang tidak
dikenal langsung melempar `TypeError` saat logger dibuat.

Keluaran nyata (jam dipalsukan agar deterministik):

```text
2026-12-31T00:00:00.000Z INFO  mulai {"apiKey":"[REDACTED]","retry":2}
2026-12-31T00:00:00.000Z WARN  lambat {"elapsedMs":900}
2026-12-31T00:00:00.000Z ERROR gagal {"secret":"[REDACTED]","detail":"x"}
{"time":"2026-12-31T00:00:00.000Z","level":"info","msg":"halo","token":"[REDACTED]","n":1}
```

`log.debug('tidak tampil')` tidak muncul karena ambangnya `info`.

### Peredaksian (`redact`)

Kunci objek yang cocok dengan pola default `/token|secret|key|password/i`
diganti `[REDACTED]`, secara rekursif dan aman terhadap siklus:

```js
const obj = { user: 'u_1', authToken: 'abc', nested: { password: 'p', ok: 1 } };
obj.self = obj;   // siklus: obj.self menunjuk objek itu sendiri
redact(obj);
```

```text
{"user":"u_1","authToken":"[REDACTED]","nested":{"password":"[REDACTED]","ok":1},"self":"[Circular]"}
```

Selain objek biasa, `redact` menangani `Error` (diubah lewat `serializeError`),
`Date` (ISO string), `Map`, `Set`, dan array. Pola redaksi bisa diganti lewat
opsi `redactPattern`.

### Child logger

```js
const child = log.child({ requestId: 'req-1' });
child.info('siap');
// 2026-12-31T00:00:00.000Z INFO  siap {"requestId":"req-1"}
```

Konteks child digabung ke setiap entri (entri menang bila kunci sama), dan
`child.isEnabled('debug')` / `isEnabled('error')` berguna untuk melewati
perhitungan mahal:

```text
isEnabled debug = false | isEnabled error = true
```

## 4. Batasan

- Redaksi hanya memeriksa **kunci**, bukan isi pesan. `log.info(secret)` tetap
  membocorkan rahasia - jangan pernah menaruh rahasia di argumen pesan.
- Redaksi adalah jaring pengaman, bukan jaminan: kunci bernama `credential`
  atau `auth` tidak cocok dengan pola default.
- `parseEnv` tidak mengekspansi variabel (`$HOME`) dan tidak mendukung nilai
  multi-baris.
- `describeConfig` perlu skema yang sama dengan saat validasi agar tanda
  `secret` dikenali; skema lain membuat nilai rahasia tampil apa adanya.

## Checklist sebelum memakai

- [ ] `.env` ada di `.gitignore`; hanya `.env.example` berisi placeholder.
- [ ] `loadConfig()` dipanggil sekali di awal program dan objeknya dibekukan.
- [ ] Semua kunci wajib punya nilai; kunci rahasia ditandai `secret: true`.
- [ ] `describeConfig()` (bukan `console.log(config)`) yang dipakai saat startup.
- [ ] Logger dibuat dengan level/format dari konfigurasi, bukan hard-code.
- [ ] Rahasia tidak pernah masuk sebagai pesan log, hanya sebagai nilai berkunci.
- [ ] `node --test` dijalankan sebelum commit (suite `tests/config.test.js` dan
      `tests/logger.test.js` mencakup perilaku di atas).
