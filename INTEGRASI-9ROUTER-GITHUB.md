# Integrasi Cloudflare + 9Router + GitHub

Status 2026-12-08: Worker `ai-ojay` live di
`https://ai-ojay.sbsojay.workers.dev`, `/health` terverifikasi ok.
Secret Worker belum terpasang, jadi `/v1/models` dan chat masih 503.

## Arsitektur

```text
GitHub repo (kode + Actions)
        |  push ke main, tes, wrangler deploy
        v
Cloudflare Worker ai-ojay  --secret-->  Groq / Gemini / OpenRouter
        ^
        |  provider OpenAI-compatible, Bearer ROUTER_API_KEY
9Router lokal di HP (127.0.0.1:20128)
```

Keputusan pemilik 2026-12-08: router cloud adalah jalur utama, 9Router
lokal di Termux adalah backup. Cloudflare Worker `ai-ojay` berperan sebagai
router cloud utama yang selalu siap. 9Router lokal memakai Cloudflare
sebagai provider utama dan provider lokalnya menjadi cadangan saat cloud
bermasalah. Dashboard 9Router tetap lokal dan tidak dibuka ke publik.

## 9Router memakai Cloudflare

Di dashboard 9Router lokal, tambah provider OpenAI-compatible / custom:

- Base URL: `https://ai-ojay.sbsojay.workers.dev/v1`
- API key: nilai `ROUTER_API_KEY` yang dibuat pemilik di Cloudflare
- Model: `auto` (fallback Groq ke Gemini ke OpenRouter), atau paksa
  `groq`, `gemini`, `openrouter`

Syaratnya secret Worker sudah terisi: `ROUTER_API_KEY` plus minimal satu
provider key. Nilai key tidak ditulis di file ini atau repo.

## GitHub deploy otomatis

Repo yang direncanakan: `sbsojay-blip/mang-ojay-9router`. Muse belum bisa
membuat repo itu sendiri, GitHub menolak dengan 403. Pemilik membuat repo
kosong lalu memilihnya di instalasi Muse GitHub App, setelah itu Muse
push isi folder ini.

Di repo GitHub, pemilik mengisi sendiri Settings, Secrets and variables,
Actions:

- `CLOUDFLARE_API_TOKEN`: token Cloudflare Workers Scripts Edit
- `CLOUDFLARE_ACCOUNT_ID`: account ID Cloudflare pemilik

Workflow `.github/workflows/deploy.yml` menjalankan tes lalu deploy Worker
`ai-ojay` setiap push ke `main`. Secret provider AI tetap hanya di
Cloudflare Worker, tidak di GitHub dan tidak di repo.
