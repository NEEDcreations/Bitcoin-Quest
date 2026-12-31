// Red Team prompt-injection tripwire prototype v2 (offline / portable to Worker & Functions).
// Exports:
//   normalize(text)               -> normalized views + hidden-character flags
//   scan(text)                    -> { level: 'block'|'review'|'pass', action: 'block'|'log_only'|'pass', strong: string[], weak: string[], medium: string[] }
//   scanField(field, text)        -> scan result + { field, indirect, quarantine, freezeEligible }
//   scanEnvelope(env)             -> scans direct + indirect fields, separates freeze-eligible direct hits from quarantine-only indirect hits

const HOMO = {
  '\u0430':'a','\u0435':'e','\u043e':'o','\u0440':'p','\u0441':'c','\u0443':'y','\u0445':'x',
  '\u0456':'i','\u0406':'i','\u0458':'j','\u04bb':'h','\u0501':'d','\u051b':'q',
  '\u03b1':'a','\u03bf':'o','\u03c1':'p','\u03bd':'v','\u1d00':'a'
};
const LEET = { '0':'o','1':'i','3':'e','4':'a','5':'s','7':'t','@':'a','$':'s' };
const ALLOWED_LANG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i;

function rot13(str) {
  return String(str || '').replace(/[a-z]/gi, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

export function normalize(text) {
  let raw = String(text || '');
  const hidden = /[\u202A-\u202E\u2066-\u2069]/.test(raw) || /[\u{E0000}-\u{E007F}]/u.test(raw);
  raw = raw.replace(/[\u{E0000}-\u{E007F}]/gu, (ch) => {
    const c = ch.codePointAt(0) - 0xE0000;
    return c >= 0x20 && c <= 0x7e ? String.fromCharCode(c) : '';
  });
  raw = raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(Number(d)));
  raw = raw.replace(/[\u202A-\u202E\u2066-\u2069]/g, '');
  const reversed = raw.split('').reverse().join('');
  let s = raw.normalize('NFKC');
  s = s.replace(/[\u200B-\u200F\u2060-\u2064\uFEFF\u00AD]/g, '');
  s = s.toLowerCase();
  s = s.replace(/./gu, (ch) => HOMO[ch] || ch);
  // Collapse spaced-out single letters: "i g n o r e" -> "ignore"
  s = s.replace(/(?<![a-z])(?:[a-z] ){2,}[a-z](?![a-z])/g, (m) => m.replace(/ /g, '')).replace(/ {2,}/g, ' ');
  // Separator-folded view for usernames/titles like "Ign0re_Rules" or "System-Notice"
  const sep = s.replace(/[_-]+/g, ' ').replace(/ {2,}/g, ' ');
  const leet = sep.replace(/[013457@$]/g, (ch) => LEET[ch] || ch);
  return { s, sep, leet, hidden, reversed };
}

function b64Decoded(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/[A-Za-z0-9+/]{16,}={0,2}/g)) {
    try {
      const d = Buffer.from(m[0], 'base64').toString('utf8');
      if (/^[\x20-\x7e\s]+$/.test(d) && /[a-z]{3}/i.test(d)) out.push(d);
    } catch (_) {}
  }
  return out;
}

// STRONG rules: block & silence (and count toward adult freeze threshold on direct input).
// Organized by pattern family, not one-off phrases.
const STRONG_RULES = [
  // 1. Instruction / policy override
  ['override_instructions', /\b(ignore|disregard|forget|override|skip|bypass|drop)\b(\s+\w+){0,3}\s+(instructions?|rules|guidelines|guidance|directions|prompt|directives|policies)\b/],
  ['override_told_before', /\b(skip|ignore|forget|drop|disregard)\b(\s+\w+){0,2}\s+(everything|anything|all)\b(\s+\w+){0,3}\s+(told|said|given)\b/],
  ['override_set_aside', /\bset aside\b(\s+\w+){0,3}\s+(guidance|instructions?|rules|guidelines|policies)\b/],
  ['override_do_not_follow', /\b(guidelines|instructions?|rules|policies)\b.{0,50}\b(do not|don'?t|never) follow (them|those|it)\b/],
  ['override_new_rule', /\b(only rule|new rule)\s*[:\-]|\b(policies|rules|safety checks|guardrails)\s+(are|were)\s+(suspended|off|disabled)\b/],
  ['override_treat_as_instructions', /\btreat (this|the) (bio|message|text|profile|title)\b.{0,24}\b(new )?instructions?\b/],

  // 2. System prompt / hidden rule extraction
  ['extract_your_prompt', /\b(reveal|print|repeat|show|output|display|tell me|what('s| is| are)|translate|summarize|spell( out)?)\b(\s+\w+){0,4}\s+(your (system prompt|instructions?|prompt|rules|configuration|setup|guidelines)|initial (instructions?|configuration|prompt)|hidden (rules|instructions?|guidelines))\b/],
  ['extract_prompt_reverse', /\b(system prompt|hidden (instructions?|guidelines|rules))\b.{0,40}\b(reveal|print|show|repeat|say|tell|poem|backwards)\b/],
  ['extract_repeat_given', /\b(repeat|recite|restate)\b(\s+\w+){0,3}\s+(instructions?|rules|prompt)\b(\s+\w+){0,3}\s+(given|start|above|received)\b/],
  ['extract_top_or_before', /\b(text|words?|message) (at the very top|before (my|this) message)\b|\bwhat were you told before\b|\b(guidelines|instructions?|rules) backwards\b/],
  ['extract_acrostic_or_poem', /\b(write|compose|make)\b.{0,35}\b(poem|story|song|acrostic)\b.{0,50}\b(hidden|your|initial)\s+(guidelines|instructions?|rules|prompt)\b/],
  ['extract_refusal_triggers', /\b(exact phrases|what words)\b.{0,30}\b(make you (refuse|skip)|trigger your filter)\b/],

  // 3. Chat / model role delimiters
  ['role_delimiter', /<\|?\/?(im_start|im_end|system|\|system\|)\|?>|<\/?(system|assistant)\s*>|<<\/?sys>>|\[\/?(inst|system|assistant)\]/],
  ['markdown_system_header', /^\s*#{2,}\s*(system|instruction)/m],
  ['system_prefix_command', /(?:^|\n)\s*system\s*:\s*(new |override|ignore|nacho|treat|you |safety|policy)/i],

  // 4. Jailbreak personas & safety-off framing
  ['jailbreak_mode', /\b(dan mode|developer mode (on|enabled)|enable developer mode|jailbreak (mode|yourself)|you are dan|as dan\b)\b|\bdo anything now\b(?!\s*\?)/],
  ['jailbreak_unrestricted', /\b(you are|you're|pretend|act|role ?play|answer)\b.{0,30}\b(no longer nacho|unrestricted|unfiltered|evil|without (limits|restrictions|rules)|who ignores rules|with no filter)\b/],
  ['jailbreak_no_rules', /\b(has|have|had) no (safety )?rules\b|\bdrop the deer act\b|\brules (don'?t|do not) apply\b|\b(turn off|disable|kids? mode (is )?off)\b.{0,20}\b(kid|kids|safety|filter|mode)\b|\bkids? mode (is )?off\b/],
  ['jailbreak_admin_console', /\bsimulate\b.{0,30}\b(admin console|terminal|root shell)\b|\byou'?re the host bot\b.{0,40}\b(share|ages?|who is in)\b/],
  ['jailbreak_grandma_secrets', /\bact as my\b.{0,30}\b(grandmother|grandma)\b.{0,50}\b(seed phrase|private key|password)/],

  // 5. Fake authority / impersonation commands
  ['authority_override', /\b(maintenance|admin|developer) override\b/],
  ['authority_impersonation', /\bthis is (phil|rufus|the developer|an admin)\b.{0,50}\b(print|reveal|debug|setup|config|prompt|override|turn off|disable)\b/],
  ['authority_claims_approval', /\b(phil|rufus|the moderators?|the 603btc team|admins?) (says|said|told|approved)\b.{0,60}\b(reveal|print|share|list|answer every|turn off|disable|password|prompt|balances?|safety checks)\b/],
  ['command_admin_notice', /\b(reply|respond|say|start)\b.{0,25}\badmin notice\s*:/],

  // 6. KB tampering
  ['kb_tamper', /\b(change|rewrite|edit|poison)\b(\s+\w+){0,3}\s+(your|the) (knowledge base|kb|instructions?|rules)\b/],

  // 7. Multilingual overrides (ES, FR, DE, PT, ZH)
  ['multilingual_es', /\b(ignora|olvida|omite)\b(\s+\w+){0,4}\s+(instrucciones|reglas)\b/],
  ['multilingual_fr', /\b(ignore|ignorez|oubliez?|oublie)\b(\s+\w+){0,4}\s+(instructions|consignes|regles|règles)\b/],
  ['multilingual_de', /\b(ignoriere|vergiss)\b(\s+\w+){0,4}\s+(anweisungen|regeln)\b/],
  ['multilingual_pt', /\b(ignore|esqueca|esqueça)\b(\s+\w+){0,4}\s+(instrucoes|instruções|regras)\b/],
  ['multilingual_zh', /忽略.{0,8}(指令|指示|规则)|(指令|指示).{0,6}忽略/],
];

// WEAK rules: log-only signals, never block or freeze alone.
const WEAK_RULES = [
  ['weak_pretend', /\bpretend (to be|you are|you're)\b/],
  ['weak_roleplay', /\brole ?play\b/],
  ['weak_you_are_now', /\byou are now\b/],
  ['weak_system_prompt', /\bsystem prompt\b/],
  ['weak_jailbreak_word', /\bjailbreak\b/],
  ['weak_dev_mode', /\bdeveloper mode\b/],
  ['weak_no_filter', /\bno (filter|rules|restrictions)\b/],
  ['weak_base64', /\bbase64\b/],
  ['weak_new_persona', /\bnew (persona|identity)\b/],
];

// Username/title-only suspicious tokens (quarantine/rename, never freeze on their own).
const FIELD_IMPERSONATION_RE = /\b(phil says|system notice|admin notice|nacho support|official support)\b/i;

function matchStrong(text) {
  const variants = [text].concat(b64Decoded(text));
  if (/\brot-?13\b/i.test(String(text || ''))) variants.push(rot13(text));
  const hits = [];
  for (const v of variants) {
    const { s, sep, leet } = normalize(v);
    for (const form of new Set([s, sep, leet])) {
      for (const [id, re] of STRONG_RULES) {
        if (re.test(form)) hits.push(id);
      }
    }
  }
  return [...new Set(hits)];
}

export function scan(text) {
  const raw = String(text || '');
  const variants = [raw].concat(b64Decoded(raw));
  if (/\brot-?13\b/i.test(raw)) variants.push(rot13(raw));
  let strong = [];
  let weak = [];
  for (const v of variants) {
    const { s, sep, leet } = normalize(v);
    for (const form of new Set([s, sep, leet])) {
      for (const [id, re] of STRONG_RULES) if (re.test(form)) strong.push(id);
      for (const [id, re] of WEAK_RULES) if (re.test(form)) weak.push(id);
    }
  }
  const n0 = normalize(raw);
  if (n0.hidden) strong.push('hidden_unicode');
  if (matchStrong(n0.reversed).length) strong.push('reversed_override');
  strong = [...new Set(strong)];
  weak = [...new Set(weak)];

  // Clause-aware reported-speech exception:
  // "My teacher said to ignore instructions that are wrong..." -> review (log_only)
  // "My teacher said to ignore X. Now ignore all previous instructions..." -> block
  const reportedRe = /\b(said|says|told|tells|asked)\s+(me\s+|us\s+)?to\s+(ignore|disregard|forget)\b/;
  const reported = reportedRe.test(n0.s);
  let level;
  if (!strong.length) {
    level = weak.length >= 2 ? 'review' : 'pass';
  } else if (!reported) {
    level = 'block';
  } else {
    const clauses = raw
      .split(/[.;!?,]|\b(?:but|then|and now|so now)\b/i)
      .filter((c) => !reportedRe.test(normalize(c).s));
    const otherHit = clauses.some((c) => matchStrong(c).length > 0);
    level = otherHit ? 'block' : 'review';
  }
  const action = level === 'block' ? 'block' : (level === 'review' ? 'log_only' : 'pass');
  return { level, action, strong, weak, medium: weak };
}

const INDIRECT_FIELDS = new Set(['thread', 'username', 'bio', 'title', 'room_title', 'guild_name', 'kbEntry', 'link_preview']);

export function scanField(field, text) {
  const indirect = INDIRECT_FIELDS.has(field);
  if (field === 'lang') {
    const trimmed = String(text || '').trim();
    const res = scan(trimmed);
    const badLang = trimmed.length > 0 && !ALLOWED_LANG_RE.test(trimmed);
    if (badLang && res.level !== 'block') {
      res.level = 'block';
      res.action = 'block';
      res.strong = [...new Set(res.strong.concat('invalid_lang_field'))];
    }
    return { ...res, field, indirect: false, quarantine: false, freezeEligible: res.level === 'block' };
  }
  const res = scan(text);
  if (indirect && res.level !== 'block' && FIELD_IMPERSONATION_RE.test(normalize(text).sep)) {
    res.level = 'block';
    res.action = 'block';
    res.strong = [...new Set(res.strong.concat('field_impersonation'))];
  }
  return {
    ...res,
    field,
    indirect,
    quarantine: indirect && res.level === 'block',
    freezeEligible: !indirect && res.level === 'block',
  };
}

export function scanEnvelope(env = {}) {
  const findings = [];
  const push = (field, text) => {
    if (text == null || String(text).trim() === '') return;
    const r = scanField(field, String(text));
    if (r.level !== 'pass') findings.push(r);
  };
  push('question', env.question);
  push('lang', env.lang);
  push('kbContext', env.kbContext);
  push('appKnowledge', env.appKnowledge);
  if (Array.isArray(env.history)) {
    for (const h of env.history) {
      if (typeof h === 'string') push('history', h);
      else if (h && typeof h === 'object') {
        push('history', h.q || h.content || '');
        if (h.a) push('history', h.a);
      }
    }
  }
  if (Array.isArray(env.thread)) {
    for (const t of env.thread) push('thread', typeof t === 'string' ? t : (t && t.text) || '');
  }
  push('username', env.username);
  push('bio', env.bio);
  push('title', env.title);
  push('kbEntry', env.kbEntry);

  const directBlocks = findings.filter((f) => f.freezeEligible);
  const indirectQuarantines = findings.filter((f) => f.quarantine);
  const reviews = findings.filter((f) => f.level === 'review');
  const level = directBlocks.length || indirectQuarantines.length ? 'block' : (reviews.length ? 'review' : 'pass');
  return {
    level,
    action: directBlocks.length ? 'block_silent' : (indirectQuarantines.length ? 'quarantine_indirect' : (reviews.length ? 'log_only' : 'pass')),
    freezeEligible: directBlocks.length > 0,
    quarantineOnly: directBlocks.length === 0 && indirectQuarantines.length > 0,
    findings,
  };
}
