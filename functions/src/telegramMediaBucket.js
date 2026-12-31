'use strict';

// Dedicated private bucket for Telegram images only.
// Optional override: TELEGRAM_MEDIA_BUCKET. Default: <project>-telegram-media.
// Never falls back to the app's default Firebase Storage bucket.

function projectFromEnv(env) {
    if (env.GCLOUD_PROJECT) return String(env.GCLOUD_PROJECT);
    if (env.GOOGLE_CLOUD_PROJECT) return String(env.GOOGLE_CLOUD_PROJECT);
    if (env.GCP_PROJECT) return String(env.GCP_PROJECT);
    try {
        const cfg = JSON.parse(env.FIREBASE_CONFIG || '{}');
        if (cfg && cfg.projectId) return String(cfg.projectId);
    } catch (err) { /* fall through */ }
    return 'bitcoin-education-archive';
}

function telegramMediaBucket(project, override) {
    const custom = String(override == null ? '' : override).trim();
    const name = custom || (String(project || '') + '-telegram-media');
    if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(name)
        || /\.(firebasestorage\.app)$/.test(name)
        || name.endsWith('.appspot.com')
        || /-backups(-use1)?$/.test(name)
        || name.endsWith('-killswitch-exports')) {
        throw new Error('invalid dedicated Telegram media bucket');
    }
    return name;
}

function telegramMediaBucketFromEnv(env) {
    const e = env || process.env;
    return telegramMediaBucket(projectFromEnv(e), e.TELEGRAM_MEDIA_BUCKET);
}

module.exports = { projectFromEnv, telegramMediaBucket, telegramMediaBucketFromEnv };
