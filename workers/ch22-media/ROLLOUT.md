# Channel 22 signed media: rollout and rollback (DRAFT, nothing applied)

Status: code only, on branch feat/ch22-signed-urls-1230. Nothing deployed.
Every step below needs Red Team review and Phil's OK. Only Rufus merges and deploys.

## Why
media.bitcoineducation.quest serves the Originals to anyone who sends a Referer
from bitcoineducation.quest (checked Dec 30: range request with that Referer
returns 206; with no Referer it returns 403). The hotlink rule is not access
control, and the object names are guessable and were published in client files
and git history. So the files move to random keys and are served only through
this Worker with short-lived signed links.

## Design
- Ship-time script functions/scripts/ch22-media-rekey.js copies the 15 objects to
  o/<32 hex>.<mp4|vtt|srt>. The id-to-key map goes to the server-only doc
  premium_config/tctv_ch22_media (clients cannot read premium_config).
- Callable getCh22MediaUrl({ videoId }) checks sign-in (no anonymous), the
  Jan 3 launch gate, Kids and seats, and Premium (or admin) unless
  premium_config/tctv_ch22 is 'open'. It returns 15-minute HMAC links for the
  mp4, vtt and srt.
- Worker ch22-media on media.bitcoineducation.quest verifies the HMAC, the
  path binding and expiry, refuses every other path (including the old
  originals/v1 names and listing), passes Range through to R2 (206), and sends
  Cache-Control: private, no-store.
- The player asks the callable at play time, renews the links about 1 minute
  before they expire, and asks again after a playback or caption error,
  resuming at the same position.
- Chosen over R2 presigned S3 URLs: presigned URLs point at
  <account>.r2.cloudflarestorage.com (CSP change), need an R2 API key pair in
  Firebase (broader than an HMAC secret), and cannot enforce the random-key
  prefix or hide the bucket endpoint. The Worker keeps the same media host,
  so CSP stays as it is.

## Secrets and settings to set at ship time
1. Generate one random secret (at least 32 bytes, e.g. openssl rand -hex 32).
2. Firebase Secret Manager: create CH22_MEDIA_HMAC_SECRET with that value
   (live, and staging if staging is tested).
3. Service account fn-get-ch22-media-url on each project, with
   roles/datastore.user and secretAccessor on CH22_MEDIA_HMAC_SECRET only
   (functions/scripts/runtime-sa-plan.js plans it).
4. Worker secret: cd workers/ch22-media && wrangler secret put CH22_MEDIA_HMAC_SECRET
   (same value).

## Rollout order
1. Run the copy script dry run, then with --apply --out <private path>. Check
   all 15 new objects exist (wrangler r2 object get on each new key).
2. Upload the map: rerun with --upload-map, or write the file to
   premium_config/tctv_ch22_media with the Admin SDK. Check the doc has 5 items.
3. Deploy the Worker without a route: cd workers/ch22-media && wrangler deploy.
   It has workers_dev = false, so it is not public yet.
4. Deploy the function only: firebase deploy --only functions:getCh22MediaUrl.
   Check a Premium test account gets links and a free account is refused.
5. Deploy hosting (client asks the callable; old URLs are gone from client files).
   Between steps 5 and 6 the player calls signed /o/ links on the public
   domain, which ignores the query and still serves them, so playback works.
   Free users cannot get links from the callable, but the old public
   originals/v1 links still work until step 6.
6. Take the old public links down: move media.bitcoineducation.quest from the
   R2 custom domain to the Worker (remove the R2 custom domain, add the
   Worker's custom domain). Make sure the bucket's r2.dev public URL is off.
   After this, unsigned requests and old originals/v1 paths get 403/404.
7. Set premium_config/tctv_ch22 { access: "premium" } at launch.
8. Old object keys: optional. Delete originals/v1/* only after Phil's yes
   (deletions need his OK). With the public domain off they are unreachable
   anyway, and keeping them makes rollback easy.
9. Check: unsigned /o/<key>.mp4 is 403; old originals/v1 path is 404; a
   signed link plays and seeks (206); an expired link is 403; captions load;
   free, Kids, seat and signed-out accounts get no links.

## Rollback
1. Put media.bitcoineducation.quest back as an R2 custom domain (public).
2. Roll hosting back to the previous release (client with direct URLs). The
   old originals/v1 objects are still in the bucket unless step 8 was done.
3. The function and Worker can stay deployed unused, or be removed later.
If only the Worker misbehaves after step 6, step 1 alone restores playback for
the old client; the new client needs the hosting rollback too.
