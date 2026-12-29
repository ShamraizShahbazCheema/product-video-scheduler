# Setup guide

You can do Part 1 alone and use the **demo channel**. Part 2 adds real YouTube publishing.

## Part 1: put the site online (Cloudflare, free plan, no payment card)

1. Create a free account at [cloudflare.com](https://dash.cloudflare.com/sign-up).
2. Press the **Deploy to Cloudflare** button in the [README](../README.md) and connect GitHub. Cloudflare makes its own copy of the repository, so give that copy a new name, such as `product-video-scheduler-live`.
3. Fill in the three secrets:
   - `APP_SECRET`: a long random text, about 40 letters and numbers. Keep it private. Changing it later stops all passwords and YouTube connections from working.
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: type `none` for now.
4. Press **Deploy**. The database, the file storage and the every-minute timer are created for you.
5. Open the `workers.dev` address, create an account, go to **YouTube** and add a demo channel.

## Part 2: connect real YouTube (Google Cloud, free)

1. Open [console.cloud.google.com](https://console.cloud.google.com/) and create a project.
2. In **APIs & Services > Library**, find **YouTube Data API v3** and press **Enable**.
3. Open **Google Auth Platform**. Choose the audience **External**, and add your own Gmail address under **Test users**.
4. In **Clients**, create a client of type **Web application**. Under **Authorised redirect URIs**, paste the address shown on the site's **YouTube** page. It ends with `/auth/google/callback`.
5. In Cloudflare, open the Worker, then **Settings > Variables and Secrets**. Replace the two Google values and save.
6. On the site, open **YouTube > Connect a channel** and tick both permissions. Google shows an "unverified app" warning because the project is in test mode.

## Optional: store files in Cloudflare R2

The free setup stores files in **Workers KV**: 24 MB per video and 1 GB in total. **R2** allows 95 MB per video and 10 GB free, but Cloudflare asks for a payment card. To switch, turn on R2 in the dashboard and run `npm run deploy:r2`. The code uses R2 by itself when the bucket is connected. Files already in KV are not moved.

**Important:** never put these secrets on GitHub, in a chat or in a screenshot.

## Google's rules to know

- **Videos stay private** until Google verifies the project, whatever visibility you choose. See [videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert).
- **In test mode, permission ends after 7 days.** Connect the channel again. See [Google's help page](https://support.google.com/cloud/answer/10311615).
- **100 uploads a day** is the default limit. See [quota](https://developers.google.com/youtube/v3/determine_quota_cost).
- **Custom thumbnails** may need a phone-verified YouTube channel.

## Run it on a computer instead

You need [Node.js](https://nodejs.org/) 22.13 or newer. Nothing else has to be installed.

```bash
npm start      # then open http://localhost:8787
npm test       # runs the 19 tests
```

Files are saved in `local/data` and the computer must stay on for videos to publish.
