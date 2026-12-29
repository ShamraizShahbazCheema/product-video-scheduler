# Product Video Scheduler

**Project 4, Big Data** by Shamraiz Shahbaz Cheema (F2023376245)

Upload product photos and finished product videos, choose a time, and the site publishes them to YouTube by itself.

### [Open the live site](https://product-video-scheduler.f2023376245.workers.dev)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ShamraizShahbazCheema/product-video-scheduler)

![Dashboard](docs/screens/dashboard.png)

## What it does

| Requirement | In this project |
|---|---|
| Website | Register, sign in, add products with photos from different angles |
| YouTube connection | Google OAuth 2.0 and YouTube Data API v3, with encrypted tokens |
| Video management | Upload, preview, rename, link to a product, delete. Files are stored in Cloudflare KV, or in R2 when it is connected |
| Scheduling | Pick a date and time. A background job checks every minute |
| Publishing | Sends title, description, tags, thumbnail and visibility, then shows the YouTube link |
| Dashboard | Scheduled, pending, successful and failed videos, with edit, delete and retry |

Videos are made in any outside tool, as the project brief allows.

## How it works

```mermaid
flowchart LR
  U[Browser] -->|photos, videos, schedule| W[Cloudflare Worker]
  W --> D[(D1 database)]
  W --> R[(File storage: KV or R2)]
  C[Timer, every minute] --> P[Publisher]
  D -->|videos that are due| P
  R -->|video in 8 MB parts| P
  P -->|YouTube Data API| Y[YouTube]
  Y -->|link and status| D
```

## Good to know

- **Google keeps uploads from unverified projects private**, whatever visibility you choose.
- **Storage:** the project brief asks for Cloudflare R2. The code supports it (`wrangler.r2.jsonc`), but R2 needs a payment card, so the default free setup uses Workers KV, with 24 MB per video.
- **The demo channel never contacts YouTube.** It is for trying the scheduler, and the dashboard marks it clearly.
- **Tested:** 19 automatic tests pass, including broken uploads, double runs and expired permission. They use a fake Google server, not real YouTube. Upload and automatic scheduling were also tested on the live site with the demo channel.

## Start

- **Online or with real YouTube:** follow the [setup guide](docs/SETUP.md).
- **On a computer:** install Node.js 22.13 or newer, run `npm start`, and open http://localhost:8787.

## Files

| Path | Content |
|---|---|
| `src/` | Worker: accounts, files, schedules, YouTube, publisher |
| `public/` | Website |
| `local/` | Runs the same code on a computer |
| `tests/` | Automatic tests |
| `docs/` | Setup guide, viva notes, screenshots |
| `report/` | Two-page project description (PDF) |
