'use strict';
// @noble/secp256k1 v3 port: known-answer vectors recorded from v1.7.1 (the
// version live functions use) must give the same accept/reject results with
// the calls now in functions/index.js:
//   nostrAuth      -> secp.schnorr.verify(sig, eventId, pubkey)
//   lnAuthCallback -> DER parse, compact r||s, secp.verify(sig, k1, key, { prehash: false })
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'secp256k1-vectors-1230.json'), 'utf8'));
const secp = require(path.join(ROOT, 'functions', 'node_modules', '@noble', 'secp256k1'));
const version = require(path.join(ROOT, 'functions', 'node_modules', '@noble', 'secp256k1', 'package.json')).version;
const indexSrc = fs.readFileSync(path.join(ROOT, 'functions', 'index.js'), 'utf8');

let pass = 0, fail = 0;
function test(name, fn) {
    try { fn(); pass++; console.log('PASS', name); }
    catch (e) { fail++; console.log('FAIL', name, e && e.message); }
}

// Same hash setup as the ported index.js.
function setupHashes() {
    if (!secp.hashes.sha256) {
        secp.hashes.sha256 = (...msgs) => {
            const h = crypto.createHash('sha256');
            msgs.forEach(m => { if (m !== undefined) h.update(m); });
            return Uint8Array.from(h.digest());
        };
    }
    if (!secp.hashes.hmacSha256) {
        secp.hashes.hmacSha256 = (key, ...msgs) => {
            const h = crypto.createHmac('sha256', key);
            msgs.forEach(m => { if (m !== undefined) h.update(m); });
            return Uint8Array.from(h.digest());
        };
    }
}

// parseDERSignature copied from functions/index.js
function parseDERSignature(buf) {
    try {
        if (buf[0] !== 0x30) return null;
        let offset = 2;
        if (buf[offset] !== 0x02) return null;
        offset++;
        const rLen = buf[offset]; offset++;
        const rBytes = buf.slice(offset, offset + rLen); offset += rLen;
        if (buf[offset] !== 0x02) return null;
        offset++;
        const sLen = buf[offset]; offset++;
        const sBytes = buf.slice(offset, offset + sLen);
        const r = BigInt('0x' + Buffer.from(rBytes).toString('hex'));
        const s = BigInt('0x' + Buffer.from(sBytes).toString('hex'));
        return { r, s };
    } catch(e) {
        return null;
    }
}

// Outcome classes as the handlers see them: accepted (true), rejected, or error
// (caught by the handler and turned into a rejection).
function nostrOutcome(v) {
    setupHashes();
    let valid = false;
    try {
        valid = secp.schnorr.verify(Buffer.from(v.sig, 'hex'), Buffer.from(v.msg, 'hex'), Buffer.from(v.pk, 'hex'));
    } catch (e1) { /* falls through to !valid */ }
    return valid === true ? 'accept' : 'reject';
}
function lnOutcome(v) {
    setupHashes();
    try {
        const parsed = parseDERSignature(Buffer.from(v.sig, 'hex'));
        if (!parsed) return 'reject';
        const compactSig = Buffer.concat([
            Buffer.from(parsed.r.toString(16).padStart(64, '0'), 'hex'),
            Buffer.from(parsed.s.toString(16).padStart(64, '0'), 'hex'),
        ]);
        const valid = secp.verify(compactSig, Buffer.from(v.k1, 'hex'), Buffer.from(v.pubkey, 'hex'), { prehash: false });
        return valid === true ? 'accept' : 'reject';
    } catch (e) {
        return 'reject';
    }
}
const want = (expect) => (expect === true ? 'accept' : 'reject');

test('installed @noble/secp256k1 is 3.3.x', () => {
    assert.ok(/^3\./.test(version), 'version ' + version);
});

test('index.js uses the v3 API at both call sites', () => {
    assert.ok(indexSrc.includes('secp.schnorr.verify(sigBytes, Buffer.from(eventId, \'hex\'), pubkeyBytes)'));
    assert.ok(!indexSrc.includes('schnorr.verifySync'));
    assert.ok(!indexSrc.includes('new secp.Signature('));
    assert.ok(!indexSrc.includes('secp.utils.sha256Sync ='));
    assert.strictEqual((indexSrc.match(/secp\.hashes\.sha256 = /g) || []).length, 2);
    assert.ok(indexSrc.includes('secp.verify(compactSig, k1Bytes, keyBytes, { prehash: false })'));
});

test('require() loads the ESM-only v3 package (needs Node 22.12+)', () => {
    assert.strictEqual(typeof secp.schnorr.verify, 'function');
    assert.strictEqual(typeof secp.verify, 'function');
});

let sAcc = 0, sRej = 0;
for (const v of vectors.schnorr) {
    test('schnorr: ' + v.name, () => {
        const got = nostrOutcome(v);
        assert.strictEqual(got, want(v.expect), 'v1 recorded ' + v.expect);
        if ('bip340' in v) assert.strictEqual(got === 'accept', v.bip340, 'differs from published BIP340 result');
        if (got === 'accept') sAcc++; else sRej++;
    });
}
let eAcc = 0, eRej = 0;
for (const v of vectors.ecdsa) {
    test('ecdsa: ' + v.name, () => {
        const got = lnOutcome(v);
        assert.strictEqual(got, want(v.expect), 'v1 recorded ' + v.expect);
        if (got === 'accept') eAcc++; else eRej++;
    });
}

test('summary', () => {
    console.log('  schnorr accepted', sAcc, 'rejected', sRej, '| ecdsa accepted', eAcc, 'rejected', eRej);
});

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
