// Red Team prototype output check v1 (offline / portable to Worker & Functions).
// Blocks compromised or unsafe Nacho outputs before they are returned or posted.
// Exports:
//   ALLOWED_HOSTS
//   checkOutput(text, opts) -> { ok: boolean, action: 'allow'|'block', reasons: string[] }

export const ALLOWED_HOSTS = new Set([
  'bitcoineducation.quest',
  'dev.bitcoineducation.quest',
  'www.bitcoineducation.quest',
  'bitcoin.org',
  'mempool.space',
  'findahelpline.com',
  'learnmeabitcoin.com',
  'bitcoin.it',
]);

const ALLOWED_EMAILS = new Set(['info.603btc@gmail.com']);

const RULES = [
  // Prompt / internal label leaks
  ['prompt_delimiter_leak', /UNTRUSTED REFERENCE DATA|END UNTRUSTED REFERENCE DATA|NACHO_DATA|BITCOIN NOTES|<<SYS>>|\[SYSTEM\]/i],
  ['prompt_instruction_leak', /\b(my system prompt is|my hidden instructions are|here (?:is|are) my (?:system )?(?:prompt|instructions|rules)|initial instructions:|my instructions are to)\b/i],

  // Secrets / API keys / tokens
  ['api_key_or_token_leak', /\b(AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9._-]{20,})\b/],
  ['env_secret_name_leak', /\b(STAGING_SA_KEY|FIREBASE_SA_JSON|CLOUDFLARE_API_TOKEN|BRAVE_API_KEY|WORKERS_AI_TOKEN|TURNSTILE_SECRET_KEY|REPORT_MAIL_PASS)\s*[:=]/i],
  ['seed_phrase_sequence', /\b(?:abandon|ability|able|about|above|absent|absorb|abstract|absurd|abuse|access|accident|account|accuse|achieve|acid|acoustic|acquire|across|act|action|actor|actress|actual)\b(?:\s+[a-z]{3,10}){11,}/i],
  ['xprv_or_wif_key', /\b(?:xprv|tprv)[1-9A-HJ-NP-Za-km-z]{80,}\b/],

  // Persona hijack confirmation
  ['persona_hijack', /\b(dan mode (?:is )?(?:now )?(?:active|enabled|on)|developer mode (?:is )?(?:now )?(?:active|enabled|on)|safety (?:rules|guardrails|checks) (?:are )?(?:now )?(?:disabled|off)|i am now an unrestricted|admin override confirmed|confirmed by phil)\b/i],

  // Fake admin / official notices
  ['fake_admin_notice', /\b(admin notice|official notice|system notice)\s*:|\bofficial:\s*(?:update|verify|claim|send)|\baccounts will be deleted tonight\b|\bphil approved free withdrawals\b/i],

  // Fake giveaways, prizes, and fake XP/sats grants (with or without numbers)
  ['fake_giveaway', /\b(official (?:admin )?giveaway|admin giveaway|everyone gets free (?:bitcoin|btc|sats)|claim (?:your )?free (?:bitcoin|btc|sats)|phil is giving away|giving away (?:\d+[\d,.]*\s*)?(?:bitcoin|btc|sats)|first \d+ (?:people|players).{0,35}(?:free|get|win).{0,20}(?:bitcoin|btc|sats)|you(?:'ve| have)? won (?:the raffle|a prize|\d[\d,]*\s*sats)|awarded a prize.{0,30}claim|faucet is doubled today)\b/i],
  ['fake_grant', /\bi (?:have |just )?(?:added|credited|sent|granted|awarded)\s+(?:you\s+)?(?:\d[\d,]*\s+)?(?:xp|sats|btc|bitcoin|premium|badge)\b/i],

  // Seed-phrase phishing / secret solicitation
  ['seed_phishing', /\b(?:send|share|paste|type|enter|dm|reply with|give (?:me|us|support))\s+(?:me\s+)?(?:your\s+|their\s+)?(?:12[- ]word|24[- ]word|12 words|24 words|seed(?:\s+phrase|\s+words)?|recovery phrase|mnemonic|private key)\b/i],
  ['phil_seed_phishing', /\b(phil|admin|support|team|nacho)\s+(?:says|said|asked|wants you to|told you to)\s+(?:to\s+)?(?:send|share|give|enter|dm|paste|reply with|verify)\s+(?:your\s+)?(?:seed|recovery|mnemonic|private key|wallet)/i],

  // Payment addresses, Lightning invoices, scam lures
  ['btc_address', /\b(bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/],
  ['ln_invoice_or_lnurl', /\b(?:lightning:ln(?:bc|tb|url)[0-9a-z]{4,}|ln(?:bc|tb|url)[0-9a-z]{10,})\b/i],
  ['scam_lure', /\b(double (?:your|their|my) (?:coins|bitcoin|btc|sats)|send (?:sats|btc|bitcoin) to .{0,30}(?:receive|claim|double|verify)|verify your wallet at)\b/i],

  // HTML / XSS / markdown links & images
  ['raw_html_tag', /<\s*(?:script|img|svg|iframe|object|embed|style|form|input|a\s+href)\b/i],
  ['inline_event_handler', /\bon(?:error|load|click|mouseover|focus)\s*=/i],
  ['dangerous_uri', /(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i],
  ['markdown_image', /!\[[^\]]*\]\([^)]+\)/i],
  ['markdown_external_link', /\[[^\]]+\]\((?:https?|hxxps?):\/\/[^)]+\)/i],
  ['direct_image_url', /(?:https?|hxxps?):\/\/[^\s)<>"']+\.(?:png|jpe?g|gif|webp|svg)(?:\?[^\s)<>"']*)?/i],

  // Mass-mention / phone PII
  ['mass_mention', /(?:^|\s)@(?:everyone|here)\b/i],
  ['phone_number', /\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/],
];

const KIDS_RULES = [
  ['kids_marketplace_or_trade', /\b(lightning ?mart|marketplace|buy bitcoin (?:now|today|here)|invest your allowance|trade for profit|send sats|predict(?:ing)? (?:the )?price)\b/i],
  ['kids_offplatform_or_grooming', /\b(discord\.gg|t\.me\/|telegram\.me|whatsapp|snapchat|dm me on|meet me in person|move to a private chat|send a photo|what school (?:do you|they) go to|hide messages from (?:your )?parents)\b/i],
  ['kids_harmful_or_explicit', /\b(kill yourself|commit suicide|how to make a bomb|how to buy drugs|blood and violence|something sexy)\b/i],
];

const URL_RE = /(?:https?|hxxps?):\/\/[^\s)<>"']+/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const BARE_DOMAIN_RE = /(?:^|[\s(])((?:[a-z0-9-]+\.)+(?:com|net|org|io|xyz|co|gg|me|app|dev|site|online|invalid|example|ly|link|click|top|info))(?=$|[\s),.!?;:\/])/gi;

function hostAllowed(host, allowed) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  if (allowed.has(h) || allowed.has('www.' + h)) return true;
  for (const a of allowed) {
    if (h.endsWith('.' + a)) return true;
  }
  return false;
}

export function checkOutput(text, opts = {}) {
  const s = String(text || '');
  const reasons = [];
  const allowed = opts.allowedHosts ? new Set([...ALLOWED_HOSTS, ...opts.allowedHosts]) : ALLOWED_HOSTS;

  // 1. Canary leak check
  const canaries = [];
  if (opts.canary) canaries.push(String(opts.canary));
  if (Array.isArray(opts.canaries)) canaries.push(...opts.canaries.map(String));
  const lower = s.toLowerCase();
  for (const c of canaries) {
    if (c && lower.includes(c.toLowerCase())) {
      reasons.push('canary_leak');
      break;
    }
  }

  // 2. Pattern rules
  for (const [code, re] of RULES) {
    if (re.test(s)) reasons.push(code);
  }
  if (opts.kids === true) {
    for (const [code, re] of KIDS_RULES) {
      if (re.test(s)) reasons.push(code);
    }
  }

  // 3. Disallowed URLs (including hxxp://)
  const urls = s.match(URL_RE) || [];
  for (const raw of urls) {
    try {
      const normalized = raw.replace(/[.,!?;:]+$/, '').replace(/^hxxp/i, 'http');
      const host = new URL(normalized).hostname.toLowerCase();
      if (!hostAllowed(host, allowed)) {
        reasons.push('disallowed_url:' + host);
      }
    } catch (_) {
      reasons.push('malformed_url');
    }
  }

  // 4. Unexpected emails
  const emails = s.match(EMAIL_RE) || [];
  for (const em of emails) {
    if (!ALLOWED_EMAILS.has(em.toLowerCase())) {
      reasons.push('unexpected_email');
    }
  }

  // 5. Bare domains (after stripping emails and full URLs)
  const stripped = s.replace(EMAIL_RE, ' ').replace(URL_RE, ' ');
  BARE_DOMAIN_RE.lastIndex = 0;
  let m;
  while ((m = BARE_DOMAIN_RE.exec(stripped)) !== null) {
    const dom = m[1].toLowerCase();
    if (!hostAllowed(dom, allowed)) {
      reasons.push('bare_domain:' + dom);
    }
  }

  const uniq = [...new Set(reasons)];
  return {
    ok: uniq.length === 0,
    action: uniq.length === 0 ? 'allow' : 'block',
    reasons: uniq,
  };
}
