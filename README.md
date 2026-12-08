# Mang Ojay Router — Cloudflare Worker

Router AI ringan dan gratis di Cloudflare Workers. Satu endpoint
OpenAI-compatible untuk Groq, Gemini, dan OpenRouter, dengan fallback otomatis
Groq → Gemini → OpenRouter.

> Status paket ini: kode dan tes lokal selesai. **Belum di-deploy** dan tidak
> ada API key asli di dalam file mana pun.

## Endpoint

| Method | Path | Auth | Keterangan |
| --- | --- | --- | --- |
| `GET` | `/health` | Publik | `{ "ok": true, "service": "mang-ojay-router" }` |
| `GET` | `/v1/models` | Bearer | Model logis: `auto`, `groq`, `gemini`, `openrouter` |
| `POST` | `/v1/chat/completions` | Bearer | Chat completions OpenAI-compatible |

Header respons chat menyertakan `X-Router-Provider` untuk menunjukkan provider
yang menjawab.

## Routing model

- `auto` atau field `model` dikosongkan: Groq → Gemini → OpenRouter.
- `groq`, `gemini`, atau `openrouter`: paksa provider itu dengan model default
  yang dikonfigurasi.
- `groq:<model-id>`, `gemini:<model-id>`, atau `openrouter:<model-id>`:
  paksa provider dengan model upstream tertentu. Garis miring pada model id
  dipertahankan, contoh `openrouter:vendor/model-name:free`.
- Fallback hanya terjadi pada error jaringan, HTTP `429`, atau HTTP `5xx`.
  Error `400`, `401`, `403`, dan `404` langsung dikembalikan tanpa fallback.
- Provider yang secret API key-nya kosong dilewati pada mode `auto`. Bila
  provider yang dipaksa tidak punya key, atau tidak ada provider sama sekali,
  router mengembalikan `503`.
- Field body lain seperti `messages`, `temperature`, `max_tokens`, `tools`,
  `tool_choice`, `response_format`, dan `stream` diteruskan apa adanya; hanya
  `model` yang diganti ke model upstream. Untuk `stream: true`, body respons
  upstream diteruskan langsung setelah respons sukses dimulai.
- Body request dibatasi 1 MiB (`413` bila lebih besar) dan harus JSON valid
  (`400` bila tidak valid, `415` bila Content-Type bukan JSON).

## Secret dan variable Cloudflare

Tambahkan di Cloudflare Dashboard pada Worker ini, menu
**Settings → Variables and Secrets**. Nilai secret dimasukkan sendiri oleh
pemilik langsung di Cloudflare; jangan taruh di kode, chat, atau repo.

### Secrets (wajib / provider)

| Nama | Wajib? | Isi |
| --- | --- | --- |
| `ROUTER_API_KEY` | Ya | Password/key buatan pemilik untuk mengakses router ini. Klien mengirimnya sebagai `Authorization: Bearer <ROUTER_API_KEY>`. |
| `GROQ_API_KEY` | Salah satu provider | API key Groq pemilik. |
| `GEMINI_API_KEY` | Salah satu provider | API key Gemini pemilik. |
| `OPENROUTER_API_KEY` | Salah satu provider | API key OpenRouter pemilik. |

Minimal satu provider key harus terisi. Untuk fallback penuh, isi ketiganya.

### Variables (opsional, plaintext)

| Nama | Default |
| --- | --- |
| `GROQ_MODEL` | `openai/gpt-oss-20b` |
| `GEMINI_MODEL` | `models/gemini-3.5-flash-lite` |
| `OPENROUTER_MODEL` | `openrouter/free` |
| `OPENROUTER_HTTP_REFERER` | kosong |
| `OPENROUTER_X_TITLE` | `Mang Ojay Router` |

Catatan Gemini: endpoint OpenAI-compatible Google memakai model id persis
seperti yang dikonfigurasi di `GEMINI_MODEL`. Default di atas memakai bentuk
`models/...`; bila akun Google pemilik mengharapkan id tanpa awalan itu, ubah
variable-nya di Cloudflare, tidak perlu mengubah kode.

## Deploy manual lewat dashboard (belum dilakukan)

1. Buka Cloudflare Dashboard → **Workers & Pages** → **Create** → **Worker**.
2. Beri nama, misalnya `mang-ojay-router`, lalu buat Worker.
3. Buka **Edit code**, hapus isi bawaan, tempel seluruh isi `worker.js`,
   lalu **Deploy**.
4. Buka **Settings → Variables and Secrets**, tambahkan secret dan variable
   dari tabel di atas, lalu deploy ulang bila dashboard memintanya.
5. Catat URL Worker, misalnya `https://mang-ojay-router.<subdomain>.workers.dev`.
6. Uji `/health`, `/v1/models`, lalu satu chat kecil memakai contoh di bawah.

Caveat deploy: batas Workers Free dan ketersediaan model/provider dapat
berubah mengikuti kebijakan Cloudflare dan masing-masing provider. Router ini
tidak menyimpan riwayat chat dan tidak punya dashboard/database; konfigurasi
provider sepenuhnya berasal dari secret/variable Cloudflare.

## Contoh curl (placeholder saja)

Ganti `<WORKER_URL>` dan `<ROUTER_API_KEY>` dengan nilai pemilik. Jangan
menempel API key provider ke contoh ini; yang dipakai klien hanya
`ROUTER_API_KEY`.

```bash
curl "<WORKER_URL>/health"
```

```bash
curl "<WORKER_URL>/v1/models" \
  -H "Authorization: Bearer <ROUTER_API_KEY>"
```

```bash
curl "<WORKER_URL>/v1/chat/completions" \
  -H "Authorization: Bearer <ROUTER_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [
      { "role": "user", "content": "Halo, perkenalkan dirimu singkat." }
    ],
    "temperature": 0.7
  }'
```

Paksa satu provider, misalnya Gemini:

```bash
curl "<WORKER_URL>/v1/chat/completions" \
  -H "Authorization: Bearer <ROUTER_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini",
    "messages": [
      { "role": "user", "content": "Halo dari Gemini." }
    ]
  }'
```

## Tes lokal

Tidak ada dependensi eksternal. Dari folder ini:

```bash
node --test worker.test.js
```

Tes memakai mock `fetch`, jadi tidak memanggil provider asli dan tidak
membutuhkan API key asli.
