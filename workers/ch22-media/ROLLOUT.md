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

**Required base:** #599 must sit on `68a0c2479` or later. The launch branch
`feat/launch-jan3-combined-1224` must be at `65b48ce7a` or newer. On the PR's
original parent a missing `premium_config/tctv_ch22` means open access; never
ship without the launch branch's Premium default.

**Cache pins:** bump the `ranking.js` pin and the `sw.js` cache to the launch
branch max + 1 (at least v2905) at ship on the launch branch.

**Rekey:** run the rekey script with `--apply` only once, writing the map to a
private path outside the repo. The script refuses any output path inside the
repo root, including the repo root itself. Running it again creates new keys
and orphans the earlier copies. If the map still needs uploading afterwards,
write the saved map file to Firestore with the Admin SDK; do not rerun the script.

**Switch window:** between the hosting deploy and the domain move, the public
R2 domain ignores the query string, so `/o/` links work without a valid
signature and the old `originals/v1` links still work with our Referer. Do the
hosting deploy and the domain move back to back, before Ep1 and before any
public or Premium user relies on the lock. Never upload Ep1 media under an
old-style name.

### Ship order (Red Team)

1. Rebase/merge #599 onto the current launch branch
   `feat/launch-jan3-combined-1224` (>= `68a0c2479`, currently `65b48ce7a` or
   newer). Confirm `functions/src/tctvCh22Gate.js` missing doc returns
   `'premium'`. Re-check head with Red Team if code changes beyond M1/L3.
2. Fix M1: add https://dev.bitcoineducation.quest (and preview origins if used)
   to `ALLOWED_ORIGINS`.
3. Fix L3 out-path check. Bump `ranking.js` pin and sw cache (L4).
4. Create secret `CH22_MEDIA_HMAC_SECRET` (`openssl rand -hex 32`) in Secret
   Manager (staging and live) and as the Worker secret, same value. Never print it.
5. Create SA `fn-get-ch22-media-url` with `roles/datastore.user` and
   secretAccessor on `CH22_MEDIA_HMAC_SECRET` only, before deploying the
   function. Phil's OK.
6. Dry run, then run the rekey script once with
   `--apply --out <private path outside repo>`. Verify 15 new `o/` objects
   (wrangler r2 object get on each new key). Write the map to
   `premium_config/tctv_ch22_media` (add `--upload-map` to that single run, or
   write the saved file with the Admin SDK); confirm 5 items. Keep the map file
   private and backed up encrypted, with restore instructions and without
   including the passphrase or keys.
7. `wrangler deploy` the Worker (`cd workers/ch22-media && wrangler deploy`,
   `workers_dev=false`). Deploy `firebase deploy --only functions:getCh22MediaUrl`.
   Check Premium test account gets links; free, Kids, seat, signed-out refused.
8. Deploy hosting (client asks the callable; old URLs are gone from client files).
9. Immediately after the hosting deploy, back to back and before Ep1, move
   `media.bitcoineducation.quest` from the R2 custom domain to the Worker
   (remove the R2 custom domain, add the Worker's custom domain). Confirm
   `r2.dev` stays disabled.
10. Purge the Cloudflare cache for `media.bitcoineducation.quest` (M2). Purge
    everything on that host, or purge all of its media URLs. The old objects
    were cached at the edge with `public, max-age=31536000, immutable`. Copies
    already in viewers' browser caches cannot be recalled.
11. Verify: old `originals/v1` mp4/vtt/srt with our Referer -> 404;
    unsigned `/o/` -> 403; signed link plays and seeks (206); expired -> 403;
    captions load; staging on dev.bitcoineducation.quest plays.
12. Keep `premium_config/tctv_ch22` Premium (absent = premium on merged code).
    Set `{ access: "premium" }` at launch. Old `originals/v1` objects stay until
    Phil says delete.
13. Phil's OK before live. QA staging check.

## Rollback
1. Put media.bitcoineducation.quest back as an R2 custom domain (public).
2. Roll hosting back to the previous release (client with direct URLs). The
   old originals/v1 objects are still in the bucket unless deleted with Phil's yes after step 12.
3. The function and Worker can stay deployed unused, or be removed later.
If only the Worker misbehaves after step 9, step 1 alone restores playback for
the old client; the new client needs the hosting rollback too.

**Warning:** rollback re-opens public access through our Referer. The old
originals/v1 objects remain public to anyone sending that Referer until the
domain is moved back to the Worker.
