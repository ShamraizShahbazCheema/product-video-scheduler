# Presentation and viva notes

## 3-minute demo
1. Create an account and add a product with front and back photos.
2. Upload a finished video and play it.
3. Schedule it on the demo channel for 1 minute later.
4. Show **Scheduled** turning into **Successful** without touching anything.
5. Show Edit, Delete, Retry and the activity list.
6. If YouTube is connected, open the link of a published video. It will be private.

## Likely questions
- **How does it publish on its own?** A Cloudflare Cron Trigger runs every minute. It looks for videos whose time has come and uploads them.
- **What if two runs start together?** Each run must first "claim" the video with one database update. Only one can succeed, so it is published once.
- **What if the internet breaks during the upload?** The video is sent in 8 MB parts (resumable upload). The next run asks YouTube how much arrived and continues from there. It tries three times.
- **What is OAuth 2.0?** The user signs in on Google's own page and allows this app to upload. The app receives a token, never the password.
- **How are tokens protected?** They are encrypted with AES-256-GCM before they are saved, and they are never sent to the browser.
- **How are passwords protected?** The browser stretches the password with 600,000 rounds of PBKDF2 and sends only the result. The server salts and hashes it again.
- **The brief says R2. Why KV?** R2 needs a payment card, which I did not want to add. The R2 code is written and tested with a local stand-in. When an R2 bucket is connected, the site uses it. Until then it uses free Workers KV.
- **What is the difference?** KV allows 24 MB per video and 1 GB in total. R2 allows 95 MB per video here and has 10 GB free. For a real business I would use R2.
- **What is D1?** D1 is an SQL database for small records such as titles, times and statuses.
- **Why is my YouTube video private?** Google keeps uploads from unverified projects private. This is Google's rule, not a fault in the app.
- **Did you test it with real YouTube?** Answer honestly. The 19 automatic tests use a fake Google server. Say "yes" only after you have connected a real channel and seen a video arrive.
- **Where are the limits?** 24 MB per video and 200 MB per user on the free setup, 20 users, and 100 YouTube uploads a day.
- **Does it create videos?** No. The brief says video generation is outside the project.
- **How is this related to Big Data?** It is an automated pipeline: collect, store in the cloud, process on a schedule, retry after errors, and report the status.
