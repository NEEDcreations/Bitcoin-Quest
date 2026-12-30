/* seed-guard.js: shared seed phrase detector (browser + Cloud Functions).
 * The browser copy (root seed-guard.js, bundled by build.sh) and the server
 * copy (functions/src/seedGuard.js) must stay byte-identical; the test
 * tests/test-seed-guard.js checks that and the BIP39 list hash.
 * Word list: official BIP39 English list (2048 words), vendored, never fetched.
 * Rule: block when 12 or more wordlist words appear in a row (numbering,
 * commas, newlines, case and spacing ignored). Up to two near-miss typos per 12 words
 * are tolerated. The checksum is NOT required: a partial or mistyped seed is
 * still dangerous. One exception: when the words are only found read run
 * together (no separators), scan() still reports a hit, but lock is true only
 * when some 12, 15, 18, 21 or 24 word window passes the BIP39 checksum.
 * Never log the text this module is given.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === "object" && module && module.exports) module.exports = api;
    if (root) root.bqSeedGuard = api;
})(typeof window !== "undefined" ? window : null, function () {
    "use strict";
    var WORDS = (
        'abandon ability able about above absent absorb abstract absurd abuse access accident account accuse ' +
        'achieve acid acoustic acquire across act action actor actress actual adapt add addict address adjust ' +
        'admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport ' +
        'aisle alarm album alcohol alert alien all alley allow almost alone alpha already also alter always ' +
        'amateur amazing among amount amused analyst anchor ancient anger angle angry animal ankle announce ' +
        'annual another answer antenna antique anxiety any apart apology appear apple approve april arch ' +
        'arctic area arena argue arm armed armor army around arrange arrest arrive arrow art artefact artist ' +
        'artwork ask aspect assault asset assist assume asthma athlete atom attack attend attitude attract ' +
        'auction audit august aunt author auto autumn average avocado avoid awake aware away awesome awful ' +
        'awkward axis baby bachelor bacon badge bag balance balcony ball bamboo banana banner bar barely ' +
        'bargain barrel base basic basket battle beach bean beauty because become beef before begin behave ' +
        'behind believe below belt bench benefit best betray better between beyond bicycle bid bike bind ' +
        'biology bird birth bitter black blade blame blanket blast bleak bless blind blood blossom blouse ' +
        'blue blur blush board boat body boil bomb bone bonus book boost border boring borrow boss bottom ' +
        'bounce box boy bracket brain brand brass brave bread breeze brick bridge brief bright bring brisk ' +
        'broccoli broken bronze broom brother brown brush bubble buddy budget buffalo build bulb bulk bullet ' +
        'bundle bunker burden burger burst bus business busy butter buyer buzz cabbage cabin cable cactus ' +
        'cage cake call calm camera camp can canal cancel candy cannon canoe canvas canyon capable capital ' +
        'captain car carbon card cargo carpet carry cart case cash casino castle casual cat catalog catch ' +
        'category cattle caught cause caution cave ceiling celery cement census century cereal certain chair ' +
        'chalk champion change chaos chapter charge chase chat cheap check cheese chef cherry chest chicken ' +
        'chief child chimney choice choose chronic chuckle chunk churn cigar cinnamon circle citizen city ' +
        'civil claim clap clarify claw clay clean clerk clever click client cliff climb clinic clip clock ' +
        'clog close cloth cloud clown club clump cluster clutch coach coast coconut code coffee coil coin ' +
        'collect color column combine come comfort comic common company concert conduct confirm congress ' +
        'connect consider control convince cook cool copper copy coral core corn correct cost cotton couch ' +
        'country couple course cousin cover coyote crack cradle craft cram crane crash crater crawl crazy ' +
        'cream credit creek crew cricket crime crisp critic crop cross crouch crowd crucial cruel cruise ' +
        'crumble crunch crush cry crystal cube culture cup cupboard curious current curtain curve cushion ' +
        'custom cute cycle dad damage damp dance danger daring dash daughter dawn day deal debate debris ' +
        'decade december decide decline decorate decrease deer defense define defy degree delay deliver ' +
        'demand demise denial dentist deny depart depend deposit depth deputy derive describe desert design ' +
        'desk despair destroy detail detect develop device devote diagram dial diamond diary dice diesel diet ' +
        'differ digital dignity dilemma dinner dinosaur direct dirt disagree discover disease dish dismiss ' +
        'disorder display distance divert divide divorce dizzy doctor document dog doll dolphin domain donate ' +
        'donkey donor door dose double dove draft dragon drama drastic draw dream dress drift drill drink ' +
        'drip drive drop drum dry duck dumb dune during dust dutch duty dwarf dynamic eager eagle early earn ' +
        'earth easily east easy echo ecology economy edge edit educate effort egg eight either elbow elder ' +
        'electric elegant element elephant elevator elite else embark embody embrace emerge emotion employ ' +
        'empower empty enable enact end endless endorse enemy energy enforce engage engine enhance enjoy ' +
        'enlist enough enrich enroll ensure enter entire entry envelope episode equal equip era erase erode ' +
        'erosion error erupt escape essay essence estate eternal ethics evidence evil evoke evolve exact ' +
        'example excess exchange excite exclude excuse execute exercise exhaust exhibit exile exist exit ' +
        'exotic expand expect expire explain expose express extend extra eye eyebrow fabric face faculty fade ' +
        'faint faith fall false fame family famous fan fancy fantasy farm fashion fat fatal father fatigue ' +
        'fault favorite feature february federal fee feed feel female fence festival fetch fever few fiber ' +
        'fiction field figure file film filter final find fine finger finish fire firm first fiscal fish fit ' +
        'fitness fix flag flame flash flat flavor flee flight flip float flock floor flower fluid flush fly ' +
        'foam focus fog foil fold follow food foot force forest forget fork fortune forum forward fossil ' +
        'foster found fox fragile frame frequent fresh friend fringe frog front frost frown frozen fruit fuel ' +
        'fun funny furnace fury future gadget gain galaxy gallery game gap garage garbage garden garlic ' +
        'garment gas gasp gate gather gauge gaze general genius genre gentle genuine gesture ghost giant gift ' +
        'giggle ginger giraffe girl give glad glance glare glass glide glimpse globe gloom glory glove glow ' +
        'glue goat goddess gold good goose gorilla gospel gossip govern gown grab grace grain grant grape ' +
        'grass gravity great green grid grief grit grocery group grow grunt guard guess guide guilt guitar ' +
        'gun gym habit hair half hammer hamster hand happy harbor hard harsh harvest hat have hawk hazard ' +
        'head health heart heavy hedgehog height hello helmet help hen hero hidden high hill hint hip hire ' +
        'history hobby hockey hold hole holiday hollow home honey hood hope horn horror horse hospital host ' +
        'hotel hour hover hub huge human humble humor hundred hungry hunt hurdle hurry hurt husband hybrid ' +
        'ice icon idea identify idle ignore ill illegal illness image imitate immense immune impact impose ' +
        'improve impulse inch include income increase index indicate indoor industry infant inflict inform ' +
        'inhale inherit initial inject injury inmate inner innocent input inquiry insane insect inside ' +
        'inspire install intact interest into invest invite involve iron island isolate issue item ivory ' +
        'jacket jaguar jar jazz jealous jeans jelly jewel job join joke journey joy judge juice jump jungle ' +
        'junior junk just kangaroo keen keep ketchup key kick kid kidney kind kingdom kiss kit kitchen kite ' +
        'kitten kiwi knee knife knock know lab label labor ladder lady lake lamp language laptop large later ' +
        'latin laugh laundry lava law lawn lawsuit layer lazy leader leaf learn leave lecture left leg legal ' +
        'legend leisure lemon lend length lens leopard lesson letter level liar liberty library license life ' +
        'lift light like limb limit link lion liquid list little live lizard load loan lobster local lock ' +
        'logic lonely long loop lottery loud lounge love loyal lucky luggage lumber lunar lunch luxury lyrics ' +
        'machine mad magic magnet maid mail main major make mammal man manage mandate mango mansion manual ' +
        'maple marble march margin marine market marriage mask mass master match material math matrix matter ' +
        'maximum maze meadow mean measure meat mechanic medal media melody melt member memory mention menu ' +
        'mercy merge merit merry mesh message metal method middle midnight milk million mimic mind minimum ' +
        'minor minute miracle mirror misery miss mistake mix mixed mixture mobile model modify mom moment ' +
        'monitor monkey monster month moon moral more morning mosquito mother motion motor mountain mouse ' +
        'move movie much muffin mule multiply muscle museum mushroom music must mutual myself mystery myth ' +
        'naive name napkin narrow nasty nation nature near neck need negative neglect neither nephew nerve ' +
        'nest net network neutral never news next nice night noble noise nominee noodle normal north nose ' +
        'notable note nothing notice novel now nuclear number nurse nut oak obey object oblige obscure ' +
        'observe obtain obvious occur ocean october odor off offer office often oil okay old olive olympic ' +
        'omit once one onion online only open opera opinion oppose option orange orbit orchard order ordinary ' +
        'organ orient original orphan ostrich other outdoor outer output outside oval oven over own owner ' +
        'oxygen oyster ozone pact paddle page pair palace palm panda panel panic panther paper parade parent ' +
        'park parrot party pass patch path patient patrol pattern pause pave payment peace peanut pear ' +
        'peasant pelican pen penalty pencil people pepper perfect permit person pet phone photo phrase ' +
        'physical piano picnic picture piece pig pigeon pill pilot pink pioneer pipe pistol pitch pizza place ' +
        'planet plastic plate play please pledge pluck plug plunge poem poet point polar pole police pond ' +
        'pony pool popular portion position possible post potato pottery poverty powder power practice praise ' +
        'predict prefer prepare present pretty prevent price pride primary print priority prison private ' +
        'prize problem process produce profit program project promote proof property prosper protect proud ' +
        'provide public pudding pull pulp pulse pumpkin punch pupil puppy purchase purity purpose purse push ' +
        'put puzzle pyramid quality quantum quarter question quick quit quiz quote rabbit raccoon race rack ' +
        'radar radio rail rain raise rally ramp ranch random range rapid rare rate rather raven raw razor ' +
        'ready real reason rebel rebuild recall receive recipe record recycle reduce reflect reform refuse ' +
        'region regret regular reject relax release relief rely remain remember remind remove render renew ' +
        'rent reopen repair repeat replace report require rescue resemble resist resource response result ' +
        'retire retreat return reunion reveal review reward rhythm rib ribbon rice rich ride ridge rifle ' +
        'right rigid ring riot ripple risk ritual rival river road roast robot robust rocket romance roof ' +
        'rookie room rose rotate rough round route royal rubber rude rug rule run runway rural sad saddle ' +
        'sadness safe sail salad salmon salon salt salute same sample sand satisfy satoshi sauce sausage save ' +
        'say scale scan scare scatter scene scheme school science scissors scorpion scout scrap screen script ' +
        'scrub sea search season seat second secret section security seed seek segment select sell seminar ' +
        'senior sense sentence series service session settle setup seven shadow shaft shallow share shed ' +
        'shell sheriff shield shift shine ship shiver shock shoe shoot shop short shoulder shove shrimp shrug ' +
        'shuffle shy sibling sick side siege sight sign silent silk silly silver similar simple since sing ' +
        'siren sister situate six size skate sketch ski skill skin skirt skull slab slam sleep slender slice ' +
        'slide slight slim slogan slot slow slush small smart smile smoke smooth snack snake snap sniff snow ' +
        'soap soccer social sock soda soft solar soldier solid solution solve someone song soon sorry sort ' +
        'soul sound soup source south space spare spatial spawn speak special speed spell spend sphere spice ' +
        'spider spike spin spirit split spoil sponsor spoon sport spot spray spread spring spy square squeeze ' +
        'squirrel stable stadium staff stage stairs stamp stand start state stay steak steel stem step stereo ' +
        'stick still sting stock stomach stone stool story stove strategy street strike strong struggle ' +
        'student stuff stumble style subject submit subway success such sudden suffer sugar suggest suit ' +
        'summer sun sunny sunset super supply supreme sure surface surge surprise surround survey suspect ' +
        'sustain swallow swamp swap swarm swear sweet swift swim swing switch sword symbol symptom syrup ' +
        'system table tackle tag tail talent talk tank tape target task taste tattoo taxi teach team tell ten ' +
        'tenant tennis tent term test text thank that theme then theory there they thing this thought three ' +
        'thrive throw thumb thunder ticket tide tiger tilt timber time tiny tip tired tissue title toast ' +
        'tobacco today toddler toe together toilet token tomato tomorrow tone tongue tonight tool tooth top ' +
        'topic topple torch tornado tortoise toss total tourist toward tower town toy track trade traffic ' +
        'tragic train transfer trap trash travel tray treat tree trend trial tribe trick trigger trim trip ' +
        'trophy trouble truck true truly trumpet trust truth try tube tuition tumble tuna tunnel turkey turn ' +
        'turtle twelve twenty twice twin twist two type typical ugly umbrella unable unaware uncle uncover ' +
        'under undo unfair unfold unhappy uniform unique unit universe unknown unlock until unusual unveil ' +
        'update upgrade uphold upon upper upset urban urge usage use used useful useless usual utility vacant ' +
        'vacuum vague valid valley valve van vanish vapor various vast vault vehicle velvet vendor venture ' +
        'venue verb verify version very vessel veteran viable vibrant vicious victory video view village ' +
        'vintage violin virtual virus visa visit visual vital vivid vocal voice void volcano volume vote ' +
        'voyage wage wagon wait walk wall walnut want warfare warm warrior wash wasp waste water wave way ' +
        'wealth weapon wear weasel weather web wedding weekend weird welcome west wet whale what wheat wheel ' +
        'when where whip whisper wide width wife wild will win window wine wing wink winner winter wire ' +
        'wisdom wise wish witness wolf woman wonder wood wool word work world worry worth wrap wreck wrestle ' +
        'wrist write wrong yard year yellow you young youth zebra zero zone zoo'
    ).split(" ");
    var MIN_RUN = 12;
    var BLOCKED_TEXT = "[blocked: possible seed phrase]";
    var WARNING = "Never share your seed phrase with anyone. Bitcoin Quest staff will never ask for it. This message was not sent.";
    var LOCKED_TEXT = "Your account is locked for your safety. Contact support at info.603btc@gmail.com.";
    var SET = Object.create(null);
    var PREFIX_COUNT = Object.create(null);
    var PREFIX_WORD = Object.create(null);
    var WORD_INDEX = Object.create(null);
    var i;
    for (i = 0; i < WORDS.length; i++) {
        SET[WORDS[i]] = true;
        WORD_INDEX[WORDS[i]] = i;
        if (WORDS[i].length >= 4) {
            var p = WORDS[i].slice(0, 4);
            PREFIX_COUNT[p] = (PREFIX_COUNT[p] || 0) + 1;
            PREFIX_WORD[p] = WORDS[i];
        }
    }
    // Common English words that must never count as a typo of a seed word.
    var STOP = Object.create(null);
    ("the and that this with have from your what when they them then than there their were been being " +
     "will would could should about just like into over some more most very much also only even well " +
     "here where which while because these those does done dont cant wont isnt want know think make " +
     "good time people really thing things going yeah okay thanks thank please hello").split(" ").forEach(function (w) { STOP[w] = true; });

    var ZW_RE = /[\u200B-\u200D\uFEFF\u2060\u00AD\u180E\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
    // Every default-ignorable, format (Cf) and control (Cc) character, except
    // the whitespace controls (tab, line breaks) that separate words. Older
    // engines without Unicode property escapes fall back to ZW_RE.
    var IGNORABLE_RE = ZW_RE;
    try {
        IGNORABLE_RE = new RegExp("[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\u0000-\\u0008\\u000E-\\u001F\\u007F-\\u0084\\u0086-\\u009F]", "gu");
    } catch (e) { /* old engines */ }

    // Blank-looking characters read as a word break: Hangul fillers, braille
    // blank, and the Unicode spaces. NFKC already turns NBSP and U+2000-200A
    // into a space; they are listed so the rule holds without NFKC too.
    // Blank-looking characters also include the ideographic space U+3000, the
    // medium mathematical space U+205F, the object replacement character
    // U+FFFC and the interlinear annotation marks U+FFF9-FFFB (#487 QA gaps).
    var BLANK_RE = /[\u3164\u115F\u1160\uFFA0\u2800\u2000-\u200A\u00A0\u202F\u205F\u3000\uFFFC\uFFF9-\uFFFB]/g;

    // One classified reading: blank-looking characters become a space, every
    // other default-ignorable, format or control character is removed.
    function stripIgnorable(text) {
        return String(text == null ? "" : text).replace(BLANK_RE, " ").replace(IGNORABLE_RE, "");
    }

    // Fallback reading: blank-looking characters removed as well, for one
    // placed inside a word.
    function stripAllIgnorable(text) {
        return String(text == null ? "" : text).replace(BLANK_RE, "").replace(IGNORABLE_RE, "");
    }

    // A second reading where each stripped character is a space. A blank-looking
    // ignorable (a Hangul filler) placed between words then still separates them.
    function ignorableToSpace(text) {
        return String(text == null ? "" : text).replace(IGNORABLE_RE, " ");
    }

    // Same markdown handling as the Telegram mirror (visibleBody): a short
    // label spliced into a word is dropped, other links keep their label,
    // and backticks are removed. Read on a copy, so the guard sees what the
    // mirror would relay. anyLabel: a spliced label of any length is dropped
    // (markup reading). The link pass reads the whole text.
    function unspliceMarkdown(text, anyLabel) {
        var v = String(text == null ? "" : text);
        if (v.indexOf("[") === -1 && v.indexOf("`") === -1) return v;
        try {
            v = anyLabel
                ? v.replace(/(\p{L})\[[^\]\[]+\]\((?:https?:\/\/|mailto:|javascript:)[^)]{0,2048}\)(?=\p{L})/giu, "$1")
                : v.replace(/(\p{L})\[[^\]\[]{1,3}\]\((?:https?:\/\/|mailto:|javascript:)[^)]{0,2048}\)(?=\p{L})/giu, "$1");
        } catch (e) { /* old engines */ }
        v = v.replace(/\[([^\]\[]+)\]\((?:https?:\/\/|mailto:|javascript:)[^)]{0,2048}\)/gi, "$1");
        return v.replace(/`/g, "");
    }

    // True when the text holds anything other than letters and digits: a
    // space, punctuation, a blank, an invisible character or markup.
    function hasWordSeparator(text) {
        var v = String(text == null ? "" : text);
        try { if (/[^\p{L}\p{N}]/u.test(v)) return true; }
        catch (e) { if (/[^A-Za-z0-9]/.test(v)) return true; }
        return hasIgnorable(v) || hasMarkup(v);
    }

    // True when removing the characters that normalization strips (combining
    // marks, blank-looking characters, invisibles) joins letters that were
    // apart, and the joined letters read as a seed phrase.
    function joinedByRemovedChars(text) {
        var v = String(text == null ? "" : text);
        var w = stripBlanksRaw(v).replace(IGNORABLE_RE, "");
        IGNORABLE_RE.lastIndex = 0;
        try { w = w.normalize("NFD").replace(COMBINING_RE, ""); } catch (e) { /* old engines */ }
        if (w === v) return false;
        var parts = w.split(/[^A-Za-z0-9]+/);
        for (var i = 0; i < parts.length; i++) {
            var tok = parts[i];
            if (tok.length < CONCAT_MIN_LEN || !/^[A-Za-z]+$/.test(tok)) continue;
            var words = segmentLetters(tok.toLowerCase());
            if (!words || words.length < MIN_RUN) continue;
            var uniq = Object.create(null), nd = 0;
            for (var j = 0; j < words.length; j++) if (!uniq[words[j]]) { uniq[words[j]] = true; nd++; }
            if (nd >= 9) return true;
        }
        return false;
    }

    // Markup reading: emphasis markers and simple tags are removed, so a
    // marker placed inside a word does not split it.
    var MARKUP_RE = /[_*~]|<\/?[a-z]+>|\]\(/i;
    function hasMarkup(text) { return MARKUP_RE.test(String(text == null ? "" : text)); }
    function stripEmphasis(v) {
        return v.replace(/<\/?(?:b|i|u|s|em|strong|code|del|ins)>/gi, "").replace(/\*\*|~~|_/g, "");
    }

    // Blanks removed before NFKC, so NBSP and the Unicode spaces (which NFKC
    // turns into a plain space) are removed too when placed inside a word.
    function stripBlanksRaw(text) {
        return String(text == null ? "" : text).replace(BLANK_RE, "");
    }

    // True when the text holds a blank-looking character (see BLANK_RE) or a
    // markdown link or backtick that unspliceMarkdown changes.
    function hasBlankOrSplice(text) {
        var v = String(text == null ? "" : text);
        BLANK_RE.lastIndex = 0;
        var found = BLANK_RE.test(v);
        BLANK_RE.lastIndex = 0;
        return found || unspliceMarkdown(v) !== v;
    }

    function betterScan(a, b) { return (b.hit && !a.hit) || b.wordCount > a.wordCount ? b : a; }

    function countListWords(stream) {
        var n = 0;
        for (var i = 0; i < stream.length; i++) if (stream[i].c !== 0) n++;
        return n;
    }

    // True when the text holds a character stripIgnorable removes.
    function hasIgnorable(text) {
        var v = String(text == null ? "" : text);
        IGNORABLE_RE.lastIndex = 0;
        var found = IGNORABLE_RE.test(v);
        IGNORABLE_RE.lastIndex = 0;
        return found;
    }
    var COMBINING_RE = /[\u0300-\u036F\u0483-\u0489\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]/g;
    // Look-alike letters -> Latin. Cyrillic, Greek, Armenian, and a few others.
    var HOMO = {
        "\u0430": "a", "\u0435": "e", "\u043e": "o", "\u0440": "p", "\u0441": "c", "\u0443": "y", "\u0445": "x",
        "\u0456": "i", "\u0455": "s", "\u0458": "j", "\u04bb": "h", "\u043a": "k", "\u043c": "m", "\u0442": "t",
        "\u043d": "h", "\u0432": "b", "\u0454": "e", "\u0473": "f", "\u0501": "d", "\u0433": "r", "\u043f": "n",
        "\u03b1": "a", "\u03b5": "e", "\u03bf": "o", "\u03c1": "p", "\u03c4": "t", "\u03c5": "u", "\u03bd": "v",
        "\u03ba": "k", "\u03b9": "i", "\u03b7": "n", "\u03c7": "x", "\u03b3": "y", "\u03b2": "b", "\u03c9": "w",
        "\u0585": "o", "\u0578": "n", "\u057d": "u", "\u0563": "q", "\u0570": "h", "\u056c": "l", "\u0581": "g",
        "\u0575": "j", "\u057c": "n", "\u057a": "w",
        "\u0131": "i", "\u0261": "g", "\u1d00": "a", "\u1d07": "e", "\u026a": "i", "\u1d0f": "o", "\u1d1c": "u"
    };
    // Known gap: only the English BIP39 list is checked. A seed written from
    // another BIP39 word list (Spanish, French, Italian, Czech, Portuguese,
    // Japanese, Korean, Chinese) is not detected. Base64 is decoded (see scan);
    // hex and other encodings are not.

    // mode: false = classified, true = every ignorable a space, "all" = every
    // ignorable and blank removed, "zws" = blanks removed and every other
    // ignorable a space (the markdown is unspliced in every mode). The "md"
    // modes are the same four readings with markup removed first.
    var MD_MODES = { md: false, mdsp: true, mdall: "all", mdzws: "zws" };
    function normalize(text, mode) {
        var md = typeof mode === "string" && mode.slice(0, 2) === "md";
        if (md) mode = MD_MODES[mode];
        var v = unspliceMarkdown(text, md);
        if (md) v = stripEmphasis(v);
        if (mode === "all" || mode === "zws") v = stripBlanksRaw(v);
        try { v = v.normalize("NFKC"); } catch (e) { /* old engines */ }
        try { v = v.normalize("NFD").replace(COMBINING_RE, ""); } catch (e) { /* old engines */ }
        if (mode === true || mode === "zws") v = ignorableToSpace(v);
        else if (mode === "all") v = v.replace(IGNORABLE_RE, "");
        else v = stripIgnorable(v);
        v = v.toLowerCase();
        var out = "";
        for (var k = 0; k < v.length; k++) { var ch = v.charAt(k); out += HOMO[ch] || ch; }
        try { out = out.normalize("NFC"); } catch (e) { /* old engines */ }
        return out;
    }

    function within1(a, b) {
        var la = a.length, lb = b.length;
        if (la - lb > 1 || lb - la > 1) return false;
        if (la === lb) { // one swapped pair of neighbours ("mountian")
            var d = -1, diffs = 0;
            for (var q = 0; q < la; q++) if (a.charCodeAt(q) !== b.charCodeAt(q)) { if (d < 0) d = q; diffs++; }
            if (diffs === 2 && d + 1 < la && a.charAt(d) === b.charAt(d + 1) && a.charAt(d + 1) === b.charAt(d)) return true;
        }
        var x = 0, y = 0, edits = 0;
        while (x < la && y < lb) {
            if (a.charCodeAt(x) === b.charCodeAt(y)) { x++; y++; continue; }
            if (++edits > 1) return false;
            if (la > lb) x++; else if (lb > la) y++; else { x++; y++; }
        }
        return edits + (la - x) + (lb - y) <= 1;
    }

    // 2 = wordlist word (or a unique 4-letter abbreviation), 1 = one-letter typo or swapped pair, 0 = break
    function classify(token) {
        if (SET[token]) return 2;
        if (token.length === 4 && PREFIX_COUNT[token] === 1 && !STOP[token]) return 2;
        if (token.length < 4 || token.length > 9 || STOP[token]) return 0;
        for (var k = 0; k < WORDS.length; k++) {
            if (within1(token, WORDS[k])) return 1;
        }
        return 0;
    }

    var CONCAT_MIN_LEN = 36; // 12 list words of 3+ letters
    var BREAK_SKIP = 2; // up to 2 non-list words or numbers inside a run
    var MAX_RUN = 64;
    var LETTER_RUN_MAX = 8 * 41;

    // Split a letter string into BIP39 words (longest match first, bounded
    // backtracking). Returns null unless the whole string splits into >= 2
    // list words.
    function segmentLetters(str) {
        var memo = Object.create(null);
        function go(pos, depth) {
            if (pos === str.length) return [];
            if (depth > 40) return null;
            var key = pos;
            if (memo[key] === false) return null;
            for (var len = Math.min(8, str.length - pos); len >= 3; len--) {
                var piece = str.substr(pos, len);
                if (!SET[piece]) continue;
                var rest = go(pos + len, depth + 1);
                if (rest) return [piece].concat(rest);
            }
            memo[key] = false;
            return null;
        }
        var res = go(0, 0);
        return res && res.length >= 2 ? res : null;
    }

    // Token stream of a message: [{ c: 0|1|2, w: token }] in order.
    // Letter-spaced words ("a b a n d o n") are joined back together.
    // Every reading to try, in order. The first three are the earlier ones;
    // the rest run only when the text has a blank or a markdown splice.
    function readingModes(text) {
        var modes = (!hasIgnorable(text) && !hasBlankOrSplice(text)) ? [false] : [false, true, "all", "zws"];
        if (hasMarkup(text)) modes = modes.concat(modes.length === 1 ? ["md"] : ["md", "mdsp", "mdall", "mdzws"]);
        return modes;
    }

    function countExact(stream) {
        var n = 0;
        for (var i = 0; i < stream.length; i++) if (stream[i].c === 2) n++;
        return n;
    }

    // The reading with the most exact list words (then the most list-like
    // tokens). Used by the cross-message window, so each half is read the
    // same way a whole message is.
    function tokenStream(text) {
        var modes = readingModes(text);
        var a = tokenStreamOf(text, modes[0]);
        var ae = countExact(a);
        for (var i = 1; i < modes.length; i++) {
            var b = tokenStreamOf(text, modes[i]);
            var be = countExact(b);
            if (be > ae || (be === ae && countListWords(b) > countListWords(a))) { a = b; ae = be; }
        }
        return a;
    }

    // noConcat: skip the run-together split (used to tell whether a hit
    // needs it).
    function tokenStreamOf(text, spaced, noConcat) {
        var norm = normalize(text, spaced);
        var raw = norm.split(/[^a-z0-9]+/);
        var toks = [];
        for (var k = 0; k < raw.length; k++) {
            var tok = raw[k];
            if (!tok) continue;
            if (/^[0-9]{1,2}$/.test(tok)) continue; // list numbering: "1." "2)" "#3"
            var m = tok.match(/^[0-9]{1,2}([a-z]+)$/); // "1abandon"
            if (m) tok = m[1];
            if (/^[0-9]+$/.test(tok)) { toks.push({ c: 0, w: "#" }); continue; } // longer numbers: a break
            toks.push(/^[a-z]+$/.test(tok) ? { c: -1, w: tok } : { c: 0, w: "?" });
        }
        // Join runs of 3+ single letters when the joined letters are a list word.
        // A run longer than LETTER_RUN_MAX letters can never join (a list
        // word has <= 8 letters and segmentLetters stops past 41 words), so
        // it is skipped without rebuilding it at every position.
        var out = [];
        var k2 = 0, runEnd = -1;
        while (k2 < toks.length) {
            if (toks[k2].c === -1 && toks[k2].w.length === 1) {
                if (k2 >= runEnd) {
                    runEnd = k2;
                    while (runEnd < toks.length && toks[runEnd].c === -1 && toks[runEnd].w.length === 1) runEnd++;
                }
                var j = runEnd;
                var joined = "";
                if (j - k2 > LETTER_RUN_MAX) { out.push(toks[k2]); k2++; continue; }
                for (var jj = k2; jj < j; jj++) joined += toks[jj].w;
                if (j - k2 >= 3 && SET[joined]) {
                    out.push({ c: 2, w: joined });
                    k2 = j;
                    continue;
                }
                // Several list words spelled letter by letter with single spaces
                // ("s c h e m e s p o t ..."): split the letters into list words.
                if (j - k2 >= 8) {
                    var seg = segmentLetters(joined);
                    if (seg) {
                        for (var z = 0; z < seg.length; z++) out.push({ c: 2, w: seg[z] });
                        k2 = j;
                        continue;
                    }
                }
            }
            out.push(toks[k2]);
            k2++;
        }
        // Seed words run together with no separator (separators removed as
        // invisibles): a long letter token that splits wholly into 12 or more
        // list words, at least 9 different, is read as those words.
        for (var c2 = 0; c2 < out.length && !noConcat; c2++) {
            var lt = out[c2];
            if (lt.c !== -1 || lt.w.length < CONCAT_MIN_LEN || SET[lt.w]) continue;
            var parts = segmentLetters(lt.w);
            if (!parts || parts.length < MIN_RUN) continue;
            var uniq = Object.create(null), nd = 0;
            for (var p2 = 0; p2 < parts.length; p2++) if (!uniq[parts[p2]]) { uniq[parts[p2]] = true; nd++; }
            if (nd < 9) continue;
            var rep2 = [], grp = { w: lt.w };
            for (var p3 = 0; p3 < parts.length; p3++) rep2.push({ c: 2, w: parts[p3], j: grp });
            out.splice.apply(out, [c2, 1].concat(rep2));
            c2 += rep2.length - 1;
        }
        for (var q = 0; q < out.length; q++) {
            if (out[q].c === -1) out[q].c = classify(out[q].w);
        }
        return out;
    }

    // A window from i to j is a seed run when it holds >= 12 list-like tokens
    // with <= 2 typos, <= BREAK_SKIP other tokens, and >= 9 distinct tokens.
    function bestRun(stream) {
        var best = 0;
        for (var i = 0; i < stream.length; i++) {
            if (stream[i].c === 0) continue; // a run starts on a list-like token
            var seeds = 0, typos = 0, breaks = 0, exact = 0;
            var seen = Object.create(null);
            var distinct = 0;
            for (var j = i; j < stream.length && j - i < MAX_RUN; j++) {
                var t = stream[j];
                if (t.c === 0) {
                    // Leading/trailing breaks never count; only breaks between list words.
                    var later = false;
                    for (var n = j + 1; n < stream.length; n++) { if (stream[n].c !== 0) { later = true; break; } }
                    if (!later) break;
                    breaks++;
                    if (breaks > BREAK_SKIP) break;
                    continue;
                }
                seeds++;
                if (t.c === 1) typos++; else exact++;
                if (!seen[t.w]) { seen[t.w] = true; distinct++; }
                // Real seeds rarely repeat a word; "bacon bacon bacon..." is not a seed.
                // A run that needed skipped breaks must be all exact list words,
                // so ordinary prose with many near-miss words is not flagged.
                var exactOk = breaks === 0 || (typos === 0 && exact >= MIN_RUN);
                if (seeds >= MIN_RUN && typos <= 2 && distinct >= 9 && exactOk && seeds > best) best = seeds;
            }
        }
        return best;
    }

    // Encoded copies: base64 / base64url runs that decode to a seed phrase.
    var B64_RE = /[A-Za-z0-9+\/_-]{48,}={0,2}/g;
    function b64Decode(s) {
        try {
            var t = s.replace(/-/g, "+").replace(/_/g, "/");
            while (t.length % 4) t += "=";
            if (typeof Buffer !== "undefined") return Buffer.from(t, "base64").toString("utf8");
            if (typeof atob === "function") {
                var bin = atob(t);
                var bytes = new Uint8Array(bin.length);
                for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                return typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8").decode(bytes) : bin;
            }
        } catch (e) { /* not base64 */ }
        return "";
    }

    // Returns { hit, wordCount }. wordCount is the longest flagged run length.
    // Never returns or stores the words themselves.
    // lock: the hit does not rest only on words read run together, or a
    // run-together window passes the checksum. Callers delete and lock only
    // when lock is true; any hit is still kept out of relays.
    // ---- Seeds written as BIP39 word numbers or as hex (#487 QA gaps).
    // A run of 12, 15, 18, 21 or 24 numbers is read as BIP39 word numbers when
    // the numbers, read as 1-based (1-2048) or 0-based (0-2047) indexes, give
    // list words that pass the BIP39 checksum. Both readings are tried because
    // lists in the wild use either. A number list with no valid checksum (a
    // score board, prices, phone numbers) is not a hit.
    // Hex is read as bytes that decode as UTF-8 text and scanned as that text
    // (a phrase written out in hex). Hex entropy on its own is not detected:
    // every 16-32 byte hex string is valid entropy, so a tx id could not be
    // told apart from it (see the PR notes).

    function hexBytes(h) {
        var out = [];
        for (var i = 0; i + 1 < h.length; i += 2) out.push(parseInt(h.slice(i, i + 2), 16));
        return out;
    }
    function bytesToUtf8(bytes) {
        try {
            if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
        } catch (e) { return ""; }
        return "";
    }

    // Index reading of a run of number strings. Only the whole run is read,
    // and only when it has exactly 12, 15, 18, 21 or 24 numbers: windows
    // inside longer runs made almost every long list of numbers hit (#496,
    // Rufus Dec 16). Returns { n, whole: true } or null.
    function indexRunWords(nums) {
        var n = nums.length;
        if (n !== 12 && n !== 15 && n !== 18 && n !== 21 && n !== 24) return null;
        if (indexRunExact(nums)) return { n: n, whole: true };
        // Zero-padded lists ("0007 0123 ..."): every number 3 or 4 digits
        // long, at least one with a leading zero (Red Team #496 finding 3).
        // 2-digit padding is not read: clock times ("07:05") would hit.
        var len = nums[0].length, pad = false, un = [];
        if (len !== 3 && len !== 4) return null;
        for (var i = 0; i < n; i++) {
            if (nums[i].length !== len) return null;
            if (nums[i].charAt(0) === "0") pad = true;
            un.push(String(parseInt(nums[i], 10)));
        }
        return pad && indexRunExact(un) ? { n: n, whole: true } : null;
    }

    // Digits in other scripts read as ASCII digits: fullwidth, Arabic-Indic,
    // extended Arabic-Indic (Persian), Devanagari, superscript and subscript.
    // The number-list and hex readings run on the folded text, so the early
    // ASCII-digit check no longer skips them (Red Team #496 finding 4).
    var FOLD_DIGIT_RE = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\uFF10-\uFF19\u2070\u00B9\u00B2\u00B3\u2074-\u2079\u2080-\u2089]/g;
    function foldDigits(text) {
        return String(text == null ? "" : text).replace(FOLD_DIGIT_RE, function (ch) {
            var c = ch.charCodeAt(0);
            if (c >= 0x660 && c <= 0x669) return String(c - 0x660);
            if (c >= 0x6F0 && c <= 0x6F9) return String(c - 0x6F0);
            if (c >= 0x966 && c <= 0x96F) return String(c - 0x966);
            if (c >= 0xFF10 && c <= 0xFF19) return String(c - 0xFF10);
            if (c === 0x2070) return "0";
            if (c === 0xB9) return "1";
            if (c === 0xB2) return "2";
            if (c === 0xB3) return "3";
            if (c >= 0x2074 && c <= 0x2079) return String(c - 0x2070);
            return String(c - 0x2080);
        });
    }

    // Seed context words (#496, Rufus Dec 16). CONTEXT_RE lists every word
    // that can sit next to an index list; they are read as spaces so a list
    // split by one is still one list. "bip39" is listed so its digits never
    // join the list.
    var CONTEXT_RE = /(^|[^a-z0-9])(seeds?|phrases?|words?|mnemonics?|backups?|recovery|recoveries|wallets?|bip[\s_-]*39)([^a-z0-9]|$)/;
    // Strong labels (Rufus Dec 17): a number-only index list locks only with
    // one of these. "seed" counts only next to "phrase" or "words". Lone
    // "seed", "words", "wallet", "backup", "phrase" and "recovery" are weak:
    // the list still blocks and alerts, but does not lock (Red Team #496
    // finding 1: "my wallet" or "how many words" plus 12 small numbers
    // locked about 1 in 8 innocent senders).
    var STRONG_CONTEXT_RE = /(^|[^a-z0-9])(seed[\s_-]*(phrases?|words?)|recovery[\s_-]*phrases?|bip[\s_-]*39|mnemonics?)([^a-z0-9]|$)/;
    function hasSeedContext(text) {
        var modes = readingModes(text);
        for (var m = 0; m < modes.length; m++) {
            var norm = normalize(text, modes[m]);
            if (STRONG_CONTEXT_RE.test(norm)) return true;
        }
        return false;
    }

    // Numbered index lists ("1. n 2. n", "1) n", "1: n", "1- n", "#1 n"):
    // the position numbers would join the run, so the values are read on
    // their own. Every number in the piece must be a position or a value,
    // positions must count up from 1 (or 0) with a marker after them or "#"
    // before them, and the values follow the usual whole-run rule (Red Team
    // #496 finding 2). Returns the value strings, or null.
    function numberedValues(piece) {
        var toks = String(piece).match(/#?\s*[0-9]+\s*[.):-]?/g) || [];
        if (toks.length < 24 || toks.length % 2) return null;
        var start = -1, vals = [];
        for (var i = 0; i < toks.length; i += 2) {
            var pos = toks[i].replace(/\s+/g, "");
            var marked = pos.charAt(0) === "#" || /[.):-]$/.test(pos);
            var pn = parseInt(pos.replace(/[^0-9]/g, ""), 10);
            if (!marked) return null;
            if (i === 0) { if (pn !== 0 && pn !== 1) return null; start = pn; }
            else if (pn !== start + i / 2) return null;
            var v = toks[i + 1].replace(/[^0-9]/g, "");
            if (toks[i + 1].indexOf("#") !== -1) return null;
            vals.push(v);
        }
        return vals;
    }

    // Run-together indexes: only the zero-padded form (every index 4 digits,
    // so 48, 60, 72, 84 or 96 digits) is read, split every 4 digits. Unpadded
    // digits run together can be split many ways, and trying them all made
    // about a quarter of random digit strings hit, so they are not read.
    function paddedIndexWords(digits) {
        if (!/^[0-9]+$/.test(digits) || digits.length % 12 !== 0 || digits.length < 48 || digits.length > 96) return 0;
        var nums = [];
        for (var i = 0; i < digits.length; i += 4) nums.push(String(parseInt(digits.substr(i, 4), 10)));
        return indexRunExact(nums);
    }

    function indexRunExact(nums) {
        var n = nums.length;
        if (n !== 12 && n !== 15 && n !== 18 && n !== 21 && n !== 24) return 0;
        for (var base = 0; base <= 1; base++) {
            var words = [], ok = true;
            for (var i = 0; i < n; i++) {
                var t = nums[i];
                if (t.length > 1 && t.charAt(0) === "0") { ok = false; break; }
                var v = parseInt(t, 10) - (base ? 0 : 1);
                if (v < 0 || v > 2047) { ok = false; break; }
                words.push(WORDS[v]);
            }
            if (ok && validChecksum(words)) return n;
        }
        return 0;
    }

    // Returns { wordCount, lockOk }. lockOk is false when the decoded text is
    // only an index list that does not meet the index lock rule (#496,
    // Rufus Dec 16): hex of an index list follows the same context rule as
    // the list itself. outer is the whole message, checked for context words.
    function hexHit(h, depth, outer) {
        h = h.toLowerCase();
        if (h.length % 2) return null;
        var bytes = hexBytes(h);
        var txt = bytesToUtf8(bytes);
        if (txt && /[a-z0-9]/i.test(txt) && depth < 2) {
            var r = scanPlain(txt);
            if (r.hit) return { wordCount: r.wordCount, lockOk: true };
            var e = encodedScan(txt, depth + 1, outer);
            if (e.wordCount) return { wordCount: e.wordCount, lockOk: e.separated || !e.indexOnly };
        }
        return null;
    }

    // True when a piece is hex written in byte groups ("33 36 30 20 31 ...")
    // whose bytes decode to text made only of digits and spaces or commas,
    // that is, hex of a digit list. Its 2-character groups are hex bytes, not
    // index numbers, so the index reading skips it; the hex check reads the
    // decoded digit list instead (#496 spaced-hex over-blocking).
    function hexGroupsOfDigitText(piece) {
        var t = String(piece).trim();
        if (!/^(?:[0-9a-f]{2}[\s:,.-]+)+[0-9a-f]{2}[\s:,.-]*$/.test(t)) return false;
        var h = t.replace(/[^0-9a-f]/g, "");
        if (h.length < 32) return false;
        var txt = bytesToUtf8(hexBytes(h));
        return !!txt && /^[0-9\s,]+$/.test(txt) && /[0-9]/.test(txt);
    }

    // Returns { wordCount, separated }. separated is true when the encoded
    // seed was written with separators (spaces, commas, newlines), so it is
    // treated like separated words; a run-together form is block only.
    function encodedScan(text, depth, outer) {
        depth = depth || 0;
        outer = typeof outer === "string" ? outer : text;
        var best = { wordCount: 0, separated: false, indexOnly: false };
        if (typeof text !== "string") return best;
        text = foldDigits(text);
        if (!/[0-9\uFF21-\uFF26\uFF41-\uFF46]/.test(text)) return best;
        var modes = readingModes(text);
        for (var m = 0; m < modes.length; m++) {
            var norm = normalize(text, modes[m]);
            if (!/[0-9]/.test(norm)) continue;
            // Number lists: numbers separated by anything but letters.
            // Context words are read as spaces, so a list split by one
            // ("12 44 seed 90 ...") is still one list.
            var pieces = norm.replace(new RegExp(CONTEXT_RE.source, "g"), " ").split(/[a-z]+/);
            for (var p = 0; p < pieces.length; p++) {
                if (hexGroupsOfDigitText(pieces[p])) continue;
                var nums = pieces[p].match(/[0-9]+/g) || [];
                var w = indexRunWords(nums);
                if (!w) {
                    var nv = numberedValues(pieces[p]);
                    if (nv) w = indexRunWords(nv);
                }
                if (w) {
                    var sep = /[0-9][^0-9]+[0-9]/.test(pieces[p]);
                    // Index lists lock only when the list is the whole run of
                    // numbers, every number is in range (checked by the
                    // reading), and a seed context word is in the message.
                    // Otherwise they block only (#496).
                    var canLock = sep && w.whole && (hasSeedContext(text) || hasSeedContext(outer));
                    if (canLock) return { wordCount: w.n, separated: true };
                    // Block only so far: a hex reading of the same text may
                    // still lock, so keep looking.
                    if (!best.wordCount) best = { wordCount: w.n, separated: false, indexOnly: true };
                    break;
                }
                for (var q = 0; q < nums.length; q++) {
                    var jw = paddedIndexWords(nums[q]);
                    if (jw) return { wordCount: jw, separated: false };
                }
            }
            // Hex: whole runs, or byte groups joined by spaces.
            // A context word made only of hex letters ("seed", "feed") next to
            // the hex is not part of it.
            // "0x" and "\\x" byte prefixes are read as separators; bytes may
            // also be joined by "/", "|" or ";" (Red Team #496 finding 5).
            var hxNorm = norm.replace(/bip[\s_-]*39/g, " ").replace(/(^|[^0-9a-z])0x(?=[0-9a-f])/g, "$1 ").replace(/\\x(?=[0-9a-f]{2})/g, " ").replace(/[a-z]+/g, function (wd) { return CONTEXT_RE.test(" " + wd + " ") ? " " : wd; });
            var hx = hxNorm.match(/[0-9a-f]+(?:[\s:,.\/|;-]+[0-9a-f]+)*/g) || [];
            for (var x = 0; x < hx.length; x++) {
                var joined = hx[x].replace(/[^0-9a-f]/g, "");
                if (joined.length < 32) continue;
                var hw = hexHit(joined, depth, outer);
                if (hw) {
                    var hsep = /[0-9a-f][\s:,.\/|;-]+[0-9a-f]/.test(hx[x]) && /\s/.test(hxNorm);
                    if (hsep && hw.lockOk) return { wordCount: hw.wordCount, separated: true };
                    if (!best.wordCount) best = { wordCount: hw.wordCount, separated: false, indexOnly: !hw.lockOk };
                }
            }
        }
        return best;
    }

    // Lists where each list word is paired with a number: numbered lists
    // ("1) name", "1. name") and "word qty" / "qty word" lists. The word
    // reading skips 1-2 digit numbers, so 12 list-word names lock like a
    // written-out seed. Such a list locks only when its words pass the
    // BIP39 checksum or the message has a strong label; otherwise it blocks
    // (relay blocked, nobody locked). Proposed Dec 17, not pushed.
    // Returns the paired words (12, 15, 18, 21 or 24) or null.
    function numberedWordList(text) {
        var sizes = { 12: 1, 15: 1, 18: 1, 21: 1, 24: 1 };
        var modes = readingModes(text);
        for (var m = 0; m < modes.length; m++) {
            var norm = foldDigits(normalize(text, modes[m]));
            if (!/[0-9]/.test(norm)) continue;
            var raw = norm.replace(/([a-z])([0-9])/g, "$1 $2").replace(/([0-9])([a-z])/g, "$1 $2").split(/[^a-z0-9]+/);
            var toks = [];
            for (var k = 0; k < raw.length; k++) if (raw[k]) toks.push(raw[k]);
            // Maximal runs of list words and numbers.
            var i = 0;
            while (i < toks.length) {
                if (!(/^[0-9]{1,4}$/.test(toks[i]) || SET[toks[i]])) { i++; continue; }
                var j = i;
                while (j < toks.length && (/^[0-9]{1,4}$/.test(toks[j]) || SET[toks[j]])) j++;
                var run = toks.slice(i, j);
                i = j;
                // The run, less one token at either end.
                var subs = [run, run.slice(1), run.slice(0, -1), run.slice(1, -1)];
                for (var q = 0; q < subs.length; q++) {
                    var sub = subs[q], words = [], nums = 0, paired = true;
                    for (var x = 0; x < sub.length; x++) {
                        if (/^[0-9]+$/.test(sub[x])) { nums++; continue; }
                        words.push(sub[x]);
                        var prevN = x > 0 && /^[0-9]+$/.test(sub[x - 1]);
                        var nextN = x + 1 < sub.length && /^[0-9]+$/.test(sub[x + 1]);
                        if (!prevN && !nextN) paired = false;
                    }
                    if (paired && nums >= 1 && sizes[words.length]) return words;
                }
            }
        }
        return null;
    }

    function scanPlain(text) {
        var modes = readingModes(text);
        var a = scanOf(text, modes[0]);
        for (var i = 1; i < modes.length && !a.hit; i++) a = betterScan(a, scanOf(text, modes[i]));
        if (!a.hit) return { hit: false, wordCount: a.wordCount, lock: false };
        // Delete and lock only when a reading finds the hit without the
        // run-together split and the text has a separator (a space, blank or
        // invisible character) or markup between or inside words. Words typed
        // run together, with no separator at all, are a hit (relay blocked)
        // but never lock.
        var lock = false;
        if (hasWordSeparator(text)) {
            for (var k = 0; k < modes.length && !lock; k++) lock = scanOf(text, modes[k], true).hit;
            // Separators that normalization removes (combining marks, blanks,
            // invisibles) can leave the words joined, so the hit then comes
            // only from the run-together split. Those forms still lock.
            if (!lock) lock = joinedByRemovedChars(text);
        }
        if (lock) {
            var nw = numberedWordList(text);
            if (nw && !validChecksum(nw) && !hasSeedContext(text)) lock = false;
        }
        return { hit: true, wordCount: a.wordCount, lock: lock };
    }

    // Mixed lists of list words and numbers (Red Team #496 finding 6):
    // "1 abandon 2 ability", "abandon1 ability2", "abandon (1)", "1=abandon",
    // half words and half indexes, or words and indexes alternating. A run is
    // every token in a row that is a list word or a number of at most 4
    // digits (letters and digits are split apart first). Two readings, both
    // need a valid BIP39 checksum over the whole run:
    //   - numbers dropped, when every number is a position or the index of
    //     the word next to it: the words alone. Locks, like separated
    //     written-out words.
    //   - numbers read as indexes (1- or 0-based), words kept. Read only with
    //     a strong label, and then locks (option A, like index lists).
    // Returns { wordCount, lock } or null.
    function mixedScan(text) {
        if (typeof text !== "string" || !/[0-9]/.test(foldDigits(text))) return null;
        var modes = readingModes(text), ctxG = new RegExp(CONTEXT_RE.source, "g"), labelCtx = -1, base0 = "";
        for (var mv = 0; mv < modes.length * 2; mv++) {
            if (!(mv & 1)) base0 = foldDigits(normalize(text, modes[mv >> 1])).replace(/bip[\s_-]*39/g, " ");
            var norm = base0;
            if (!/[0-9]/.test(norm)) continue;
            // Second pass: label words read as spaces ("seed" and "phrase"
            // are list words too, so a label would join the run).
            if (mv & 1) norm = norm.replace(ctxG, "$1 $3").replace(ctxG, "$1 $3");
            var raw = norm.replace(/([a-z])([0-9])/g, "$1 $2").replace(/([0-9])([a-z])/g, "$1 $2").split(/[^a-z0-9]+/);
            var runs = [], cur = [];
            for (var k = 0; k <= raw.length; k++) {
                var t = k < raw.length ? raw[k] : null;
                if (t === "") continue;
                if (t !== null && (SET[t] || /^[0-9]{1,4}$/.test(t))) { cur.push(t); continue; }
                // The whole run, or the run less one token at either end
                // ("my", "hello" before the list).
                if (cur.length >= 12) runs.push(cur, cur.slice(1), cur.slice(0, -1), cur.slice(1, -1));
                cur = [];
            }
            for (var r = 0; r < runs.length; r++) {
                var run = runs[r], words = [], nNum = 0;
                for (var i = 0; i < run.length; i++) { if (SET[run[i]]) words.push(run[i]); else nNum++; }
                if (!nNum || !words.length) continue;
                var nw = words.length;
                if ((nw === 12 || nw === 15 || nw === 18 || nw === 21 || nw === 24) && numbersAreLabels(run) && validChecksum(words)) return { wordCount: nw, lock: true };
                var n = run.length;
                if (n !== 12 && n !== 15 && n !== 18 && n !== 21 && n !== 24) continue;
                // Index reading, only with a strong label: 6 list words and 6
                // numbers up to 2048 pass the checksum about 1 in 8 by chance
                // ("power 1200 level 340 ..."). Needs at least 3 numbers and 3
                // list words that are not label words, and real indexes are
                // spread over 1..2048, so at most one number may be below 100.
                if (labelCtx < 0) labelCtx = hasSeedContext(text) ? 1 : 0;
                if (!labelCtx || nNum < 3) continue;
                var small = 0, plainW = 0;
                for (var sm = 0; sm < run.length; sm++) {
                    if (!SET[run[sm]]) { if (parseInt(run[sm], 10) < 100) small++; }
                    else if (!CONTEXT_RE.test(" " + run[sm] + " ")) plainW++;
                }
                if (small > 1 || plainW < 3) continue;
                for (var base = 0; base <= 1; base++) {
                    var seq = [], ok = true;
                    for (var j = 0; j < n && ok; j++) {
                        if (SET[run[j]]) { seq.push(run[j]); continue; }
                        if (run[j].length > 1 && run[j].charAt(0) === "0") { ok = false; break; }
                        var v = parseInt(run[j], 10) - (base ? 0 : 1);
                        if (v < 0 || v > 2047) ok = false; else seq.push(WORDS[v]);
                    }
                    if (ok && validChecksum(seq)) return { wordCount: n, lock: true };
                }
            }
        }
        return null;
    }

    // True when every number in a mixed run is a position (counting up from
    // 0 or 1 in order) or the list index of the word right before or after it
    // (same base throughout). Quantities or scores between words are neither,
    // so "apple 3 banana 2 ..." is not read as a seed.
    function numbersAreLabels(run) {
        var nums = [], i;
        for (i = 0; i < run.length; i++) if (!SET[run[i]]) nums.push(parseInt(run[i], 10));
        for (var st = 0; st <= 1; st++) {
            var seqOk = true;
            for (i = 0; i < nums.length; i++) if (nums[i] !== st + i) { seqOk = false; break; }
            if (seqOk) return true;
        }
        for (var b = 0; b <= 1; b++) {
            var ok = true;
            for (i = 0; i < run.length && ok; i++) {
                if (SET[run[i]]) continue;
                var v = parseInt(run[i], 10) - b;
                var prev = i > 0 && SET[run[i - 1]] && WORDS[v] === run[i - 1];
                var next = i + 1 < run.length && SET[run[i + 1]] && WORDS[v] === run[i + 1];
                if (!prev && !next) ok = false;
            }
            if (ok) return true;
        }
        return false;
    }

    // Private keys (Rufus Dec 17). Checked on the text with case kept.
    //   - Extended private keys (xprv, tprv, yprv, zprv, uprv, vprv and the
    //     upper-case multisig forms) and WIF keys (5..., K..., L..., 9...,
    //     c...) with a valid Base58Check checksum: lock, like a separated
    //     seed. A random string passes the checksum about 1 in 4 billion.
    //   - A 64-hex key (run together, 0x-prefixed, spaced bytes or grouped)
    //     only with a key label (private key, privkey, priv, secret key,
    //     WIF) or a strong seed label. 32 to 64 hex (BIP39 entropy) only with
    //     a strong seed label. Block only: tx ids, block hashes and hashed
    //     game seeds are 64 hex too, and a question like "is this my private
    //     key?" next to a tx id must not lock anyone. Lone "seed" does not
    //     count (provably fair server and client seeds are 64 hex).
    var B58_ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    function b58check(str) {
        var bytes = [0];
        for (var i = 0; i < str.length; i++) {
            var carry = B58_ALPHA.indexOf(str.charAt(i));
            if (carry < 0) return null;
            for (var j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 255; carry >>= 8; }
            while (carry) { bytes.push(carry & 255); carry >>= 8; }
        }
        for (var z = 0; z < str.length && str.charAt(z) === "1"; z++) bytes.push(0);
        bytes.reverse();
        while (bytes.length > 1 && bytes[0] === 0 && bytes.length > str.length) bytes.shift();
        if (bytes.length < 5) return null;
        var payload = bytes.slice(0, bytes.length - 4), sum = sha256(sha256(payload));
        for (var c = 0; c < 4; c++) if (sum[c] !== bytes[payload.length + c]) return null;
        return payload;
    }
    var KEY_CONTEXT_RE = /(^|[^a-z0-9])(private[\s_-]*keys?|priv[\s_-]*keys?|privkeys?|priv|secret[\s_-]*keys?|secret[\s_-]*exponent|wif)([^a-z0-9]|$)/;
    function hasKeyContext(text) {
        var modes = readingModes(text);
        for (var m = 0; m < modes.length; m++) if (KEY_CONTEXT_RE.test(normalize(text, modes[m]))) return true;
        return false;
    }
    function keyScan(text) {
        var v = String(text == null ? "" : text);
        var reads = [stripIgnorable(v), stripAllIgnorable(stripBlanksRaw(v))];
        for (var rd = 0; rd < reads.length; rd++) {
            var t = reads[rd];
            try { t = t.normalize("NFKC"); } catch (e) { /* old engines */ }
            var ext = t.match(/[xtyzuvXYZUV]prv[1-9A-HJ-NP-Za-km-z]{100,112}/g) || [];
            for (var i = 0; i < ext.length; i++) {
                var p = b58check(ext[i]);
                if (p && p.length === 78 && p[45] === 0) return { wordCount: 12, lock: true };
            }
            var wif = t.match(/[1-9A-HJ-NP-Za-km-z]{51,52}/g) || [];
            for (var w = 0; w < wif.length; w++) {
                if (!/^[5KL9c]/.test(wif[w])) continue;
                var q = b58check(wif[w]);
                if (q && (q[0] === 0x80 || q[0] === 0xEF) && (q.length === 33 || (q.length === 34 && q[33] === 1))) return { wordCount: 12, lock: true };
            }
        }
        // Cheap precheck: a label must be in the text (invisibles removed).
        var flat = stripAllIgnorable(stripBlanksRaw(v));
        try { flat = flat.normalize("NFKC"); } catch (e) { /* old engines */ }
        if (!/priv|secret|wif|seed|recovery|bip|mnemonic/i.test(flat)) return null;
        var keyCtx = -1, strong = -1;
        var modes = readingModes(v);
        for (var m = 0; m < modes.length; m++) {
            var norm = foldDigits(normalize(v, modes[m])).replace(/(^|[^0-9a-z])0x(?=[0-9a-f])/g, "$1 ").replace(/\\x(?=[0-9a-f]{2})/g, " ");
            // Hex runs start and end on a word edge, so the "f" of "wif" or
            // the "e" of "secret" never joins the key.
            var hx = [], hm, hre = /(?:^|[^0-9a-z])([0-9a-f]+(?:[\s:,.\/|;-]+[0-9a-f]+)*)(?![0-9a-z])/g;
            while ((hm = hre.exec(norm))) hx.push(hm[1]);
            for (var x = 0; x < hx.length; x++) {
                var joined = hx[x].replace(/[^0-9a-f]/g, ""), len = joined.length;
                if (len !== 32 && len !== 40 && len !== 48 && len !== 56 && len !== 64) continue;
                // A list of decimal numbers is not hex: a real key has hex
                // letters, and grouped hex comes in whole bytes.
                if (!/[a-f]/.test(joined) || /(^|[^0-9a-f])(?:[0-9a-f]{2})*[0-9a-f](?![0-9a-f])/.test(hx[x])) continue;
                if (strong < 0) strong = hasSeedContext(v) ? 1 : 0;
                if (strong) return { wordCount: 12, lock: false };
                if (len !== 64) continue;
                if (keyCtx < 0) keyCtx = hasKeyContext(v) ? 1 : 0;
                if (keyCtx) return { wordCount: 12, lock: false };
            }
        }
        return null;
    }

    function scan(text) {
        var a = scanPlain(text);
        if (a.hit && a.lock) return a;
        var e = encodedScan(text, 0);
        if (e.wordCount) {
            a = { hit: true, wordCount: Math.max(a.wordCount, e.wordCount), lock: a.lock || e.separated };
            if (a.lock) return a;
        }
        var mx = mixedScan(text);
        if (mx) {
            a = { hit: true, wordCount: Math.max(a.wordCount, mx.wordCount), lock: a.lock || mx.lock };
            if (a.lock) return a;
        }
        var k = keyScan(text);
        if (k) a = { hit: true, wordCount: Math.max(a.wordCount, k.wordCount), lock: a.lock || k.lock };
        return a;
    }

    // ---- BIP39 checksum for run-together readings (SHA-256, synchronous).
    var SHA_K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    // bytes: array of 0-255. Returns the 32-byte digest as an array.
    function sha256(bytes) {
        var m = bytes.slice(), bitLen = bytes.length * 8;
        m.push(0x80);
        while (m.length % 64 !== 56) m.push(0);
        for (var s = 7; s >= 0; s--) m.push(s >= 4 ? 0 : (bitLen >>> (s * 8)) & 255);
        var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var w = new Array(64);
        for (var o = 0; o < m.length; o += 64) {
            for (var t = 0; t < 16; t++) w[t] = (m[o + t * 4] << 24) | (m[o + t * 4 + 1] << 16) | (m[o + t * 4 + 2] << 8) | m[o + t * 4 + 3];
            for (t = 16; t < 64; t++) {
                var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
                var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
                w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
            }
            var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
            for (t = 0; t < 64; t++) {
                var t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[t] + w[t]) | 0;
                var t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
            }
            h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
            h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
        }
        var out = [];
        for (var q = 0; q < 8; q++) out.push((h[q] >>> 24) & 255, (h[q] >>> 16) & 255, (h[q] >>> 8) & 255, h[q] & 255);
        return out;
    }

    // True when the words (12, 15, 18, 21 or 24 list words) pass the BIP39 checksum.
    function validChecksum(words) {
        var n = (words || []).length;
        if (n < 12 || n > 24 || n % 3 !== 0) return false;
        var bits = [];
        for (var x = 0; x < n; x++) {
            var ix = WORD_INDEX[words[x]];
            if (ix === undefined) return false;
            for (var b = 10; b >= 0; b--) bits.push((ix >> b) & 1);
        }
        var cs = n / 3, entBits = n * 11 - cs, bytes = [];
        for (var k = 0; k < entBits / 8; k++) {
            var v = 0;
            for (var y = 0; y < 8; y++) v = (v << 1) | bits[k * 8 + y];
            bytes.push(v);
        }
        var first = sha256(bytes)[0];
        for (var z = 0; z < cs; z++) if (((first >> (7 - z)) & 1) !== bits[entBits + z]) return false;
        return true;
    }

    // Every whole split of a letter string into list words, up to max.
    function segmentAll(str, max) {
        var out = [], dead = Object.create(null), cur = [];
        function go(pos) {
            if (pos === str.length) { out.push(cur.slice()); return true; }
            if (dead[pos]) return false;
            var any = false;
            for (var len = Math.min(8, str.length - pos); len >= 3 && out.length < max; len--) {
                var piece = str.substr(pos, len);
                if (!SET[piece]) continue;
                cur.push(piece);
                if (go(pos + len)) any = true;
                cur.pop();
            }
            if (!any) dead[pos] = true;
            return any;
        }
        go(0);
        return out;
    }

    var CHECK_LENS = [12, 15, 18, 21, 24];
    var SEG_ALT_MAX = 16, COMBO_MAX = 64, CHECK_BUDGET = 20000;

    // A run-together group passes only when the whole group, in one of its
    // splits, is exactly 12, 15, 18, 21 or 24 list words with a valid
    // checksum. Other list words before or after the group are trimmed.
    // A window that covers only part of the group is not enough.
    function checksumRun(text, modes) {
        var budget = { n: CHECK_BUDGET };
        for (var m = 0; m < modes.length; m++) {
            var stream = tokenStreamOf(text, modes[m]);
            var runs = [[]];
            for (var i = 0; i < stream.length; i++) {
                var t = stream[i];
                var run = runs[runs.length - 1];
                if (t.j) {
                    var grp = t.j;
                    while (i + 1 < stream.length && stream[i + 1].j === grp) i++;
                    run.push(segmentAll(grp.w, SEG_ALT_MAX));
                } else if (t.c === 2) {
                    run.push([[SET[t.w] ? t.w : PREFIX_WORD[t.w]]]);
                } else if (run.length) {
                    runs.push([]);
                }
            }
            for (var r = 0; r < runs.length; r++) {
                if (runHasWholeChecksum(runs[r], budget)) return true;
                if (budget.n <= 0) return false;
            }
        }
        return false;
    }

    function wholeIsChecksum(words, budget) {
        if (CHECK_LENS.indexOf(words.length) === -1) return false;
        if (--budget.n < 0) return false;
        return validChecksum(words);
    }

    function runHasWholeChecksum(run, budget) {
        for (var g = 0; g < run.length; g++) {
            if (run[g].length === 1 && run[g][0].length === 1) continue; // a single spaced word, not a run-together group
            for (var b = 0; b < run[g].length; b++) {
                if (wholeIsChecksum(run[g][b], budget)) return true;
                if (budget.n < 0) return false;
            }
        }
        return false;
    }

    function runHasChecksum(run, budget) {
        var combos = [[]];
        for (var g = 0; g < run.length; g++) {
            var next = [];
            for (var a = 0; a < combos.length && next.length < COMBO_MAX; a++) {
                for (var b = 0; b < run[g].length && next.length < COMBO_MAX; b++) next.push(combos[a].concat(run[g][b]));
            }
            combos = next;
        }
        for (var c = 0; c < combos.length; c++) {
            var words = combos[c];
            for (var l = 0; l < CHECK_LENS.length; l++) {
                var len = CHECK_LENS[l];
                for (var s = 0; s + len <= words.length; s++) {
                    if (--budget.n < 0) return false;
                    if (validChecksum(words.slice(s, s + len))) return true;
                }
            }
        }
        return false;
    }

    function scanOf(text, spaced, noConcat) {
        var stream = tokenStreamOf(text, spaced, noConcat);
        var seeds = 0;
        for (var e = 0; e < stream.length; e++) if (stream[e].c !== 0) seeds++;
        var best = 0;
        // Cheap precheck: most chat lines stop here without the window search.
        if (seeds >= MIN_RUN - 2) best = bestRun(stream);
        if (best < MIN_RUN) {
            var found = String(text == null ? "" : text).match(B64_RE) || [];
            for (var b = 0; b < found.length && b < 8; b++) {
                var decoded = b64Decode(found[b]);
                if (!decoded || decoded.length < 36 || !/[a-z]{3,}\s+[a-z]{3,}/i.test(decoded)) continue;
                var r = bestRun(tokenStreamOf(decoded, spaced, noConcat));
                if (r > best) best = r;
            }
        }
        return { hit: best >= MIN_RUN, wordCount: best };
    }

    // ---- Cross-message window. A phrase split over a sender's last few
    // messages is caught when one run of exact list words carries on across
    // the message boundaries: the end of one message, then the start of the
    // next (whole middle messages in between), with at most BREAK_SKIP other
    // words in the whole run. Plain words between the halves end the run, so
    // ordinary chat does not add up.
    // A window stream holds shape codes only, never words or word hashes:
    // 2 = exact list word, 3 = exact list word already used earlier in the
    // same message, 1 = near-miss typo of a list word, 0 = anything else
    // (other word, number). The codes cannot be turned back into words; code 1
    // only says "this position was a near miss". A run may hold one near-miss
    // (a 12-word phrase with one typo, split over messages, is still caught).
    var WINDOW_MSGS = 4;
    var WINDOW_MS = 2 * 60 * 1000;
    var SEED_TOKENS = 12;
    var WINDOW_TYPOS = 1; // near-miss words allowed in one window run (2 raised false positives past QA's bar)

    function seedTokens(stream) {
        var out = [];
        var seen = Object.create(null);
        for (var i = 0; i < (stream || []).length; i++) {
            var t = stream[i];
            if (t && t.c === 2) {
                out.push({ c: seen[t.w] ? 3 : 2 });
                seen[t.w] = true;
            } else if (t && t.c === 1) {
                out.push({ c: 1 });
            } else {
                out.push({ c: 0 });
            }
        }
        return out;
    }

    // Compact string form for a server-only window record: "2203...".
    function encodeShape(tokens) {
        var s = "";
        for (var i = 0; i < (tokens || []).length; i++) {
            var c = tokens[i] && tokens[i].c;
            s += (c === 1 || c === 2 || c === 3) ? String(c) : "0";
        }
        return s;
    }
    function decodeShape(str) {
        var out = [];
        var v = typeof str === "string" ? str : "";
        for (var i = 0; i < v.length; i++) {
            var ch = v.charAt(i);
            out.push({ c: ch === "1" ? 1 : (ch === "2" ? 2 : (ch === "3" ? 3 : 0)) });
        }
        return out;
    }

    // Recent messages: [{ at, stream: seedTokens(...) }] oldest first, newest
    // last. A hit is a run of >= 12 exact list words (>= 9 not repeated within
    // their message) that starts in an earlier message and ends in the newest
    // one, all inside the 2-minute window, with <= BREAK_SKIP other tokens in
    // the run. Returns { hit, wordCount, msgs } where msgs are the indexes (into
    // the given list) of the messages the run covers.
    function windowHit(recent) {
        var all = recent || [];
        var offset = Math.max(0, all.length - WINDOW_MSGS);
        var list = all.slice(offset);
        var none = { hit: false, wordCount: 0, msgs: [] };
        if (list.length < 2) return none;
        var last = list.length - 1;
        var newestAt = list[last].at || 0;
        var first = 0;
        while (first < last && newestAt - (list[first].at || 0) > WINDOW_MS) first++;
        if (first >= last) return none;
        var joined = [];
        for (var k = first; k < list.length; k++) {
            var st = list[k].stream || [];
            for (var q = 0; q < st.length; q++) {
                var c = st[q] && st[q].c;
                joined.push({ c: (c === 1 || c === 2 || c === 3) ? c : 0, m: k });
            }
        }
        var best = 0, from = -1;
        for (var i = 0; i < joined.length; i++) {
            if (joined[i].c === 0 || joined[i].m === last) continue;
            if (i > 0 && (joined[i - 1].c === 2 || joined[i - 1].c === 3)) continue; // only from the start of a run of exact words (a typo may start one, #452 N14)
            var seeds = 0, distinct = 0, breaks = 0, typos = 0;
            for (var j = i; j < joined.length && j - i < MAX_RUN; j++) {
                var t = joined[j];
                if (t.c === 0) {
                    if (++breaks > BREAK_SKIP) break;
                    continue;
                }
                if (t.c === 1 && ++typos > WINDOW_TYPOS) break;
                seeds++;
                if (t.c === 2) distinct++;
                if (t.m === last && seeds >= SEED_TOKENS && distinct >= 9 && seeds > best) { best = seeds; from = joined[i].m; }
            }
        }
        if (best < SEED_TOKENS) return none;
        var msgs = [];
        for (var n = from; n <= last; n++) msgs.push(n + offset);
        return { hit: true, wordCount: best, msgs: msgs };
    }

    // Longest run of exact list words (<= BREAK_SKIP other words inside) in
    // one message. Used to keep likely halves of a phrase out of push previews.
    function listRun(text) {
        var st = seedTokens(tokenStream(text));
        for (var x = 0; x < st.length; x++) if (st[x].c === 1) st[x] = { c: 0 }; // exact words only
        var best = 0;
        for (var i = 0; i < st.length; i++) {
            if (st[i].c === 0 || (i > 0 && st[i - 1].c !== 0)) continue;
            var seeds = 0, breaks = 0;
            for (var j = i; j < st.length && j - i < MAX_RUN; j++) {
                if (st[j].c === 0) { if (++breaks > BREAK_SKIP) break; continue; }
                seeds++;
                if (seeds > best) best = seeds;
            }
        }
        return best;
    }

    function hasSeedPhrase(text) { return scan(text).hit; }

    // Any of the given string fields looks like a seed phrase.
    function anyField(obj, fields) {
        if (!obj) return false;
        for (var k = 0; k < fields.length; k++) {
            var v = obj[fields[k]];
            if (typeof v === "string" && hasSeedPhrase(v)) return true;
        }
        return false;
    }

    return {
        WORD_COUNT: WORDS.length,
        MIN_RUN: MIN_RUN,
        BLOCKED_TEXT: BLOCKED_TEXT,
        WARNING: WARNING,
        LOCKED_TEXT: LOCKED_TEXT,
        words: function () { return WORDS.slice(); },
        tokenStream: tokenStream,
        seedTokens: seedTokens,
        encodeShape: encodeShape,
        decodeShape: decodeShape,
        windowHit: windowHit,
        listRun: listRun,
        WINDOW_MSGS: WINDOW_MSGS,
        WINDOW_MS: WINDOW_MS,
        scan: scan,
        validChecksum: validChecksum,
        hasSeedPhrase: hasSeedPhrase,
        stripIgnorable: stripIgnorable,
        ignorableToSpace: ignorableToSpace,
        stripAllIgnorable: stripAllIgnorable,
        anyField: anyField,
    };
});
