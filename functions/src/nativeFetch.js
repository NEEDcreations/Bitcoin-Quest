'use strict';

// Drop-in stand-in for node-fetch v2, backed by Node's built-in global fetch
// (Node 18+; functions run on Node 22). It keeps the node-fetch v2 options the
// functions rely on:
//   timeout  - ms limit for the response headers, then again for reading the
//              body. Throws a FetchError with type 'request-timeout' or
//              'body-timeout', same message shape as node-fetch.
//   size     - max response body bytes. Throws a FetchError with type
//              'max-size' when the body goes over it.
//   redirect - passed through ('manual' returns the 3xx response).
//   compress - ignored. node-fetch used it to turn off gzip; the LNURL and tip
//              callers also send 'Accept-Encoding: identity'. Built-in fetch
//              decodes gzip itself, and the size limit counts decoded bytes.
//   signal, method, headers, body - passed through unchanged.
// With no timeout and no size, the native Response is returned as is.

function fetchError(message, type, systemError) {
    const err = new Error(message);
    err.name = 'FetchError';
    err.type = type;
    if (systemError) {
        err.code = systemError.code;
        err.errno = systemError.errno;
    }
    return err;
}

function urlText(url) {
    if (url && typeof url === 'object' && typeof url.url === 'string') return url.url;
    return String(url);
}

async function readBody(res, size, timeout, url) {
    if (!res.body) return Buffer.alloc(0);
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let timer = null;
    let timedOut = false;
    let timeoutReject = null;
    const timeoutPromise = timeout > 0 ? new Promise((_, reject) => { timeoutReject = reject; }) : null;
    if (timeoutPromise) timeoutPromise.catch(() => {});
    if (timeoutPromise) {
        timer = setTimeout(() => {
            timedOut = true;
            reader.cancel().catch(() => {});
            timeoutReject(fetchError('Response timeout while trying to fetch ' + url + ' (over ' + timeout + 'ms)', 'body-timeout'));
        }, timeout);
    }
    try {
        for (;;) {
            const step = reader.read();
            step.catch(() => {});
            const { done, value } = timeoutPromise ? await Promise.race([step, timeoutPromise]) : await step;
            if (timedOut) throw fetchError('Response timeout while trying to fetch ' + url + ' (over ' + timeout + 'ms)', 'body-timeout');
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            if (size > 0 && total + value.byteLength > size) {
                reader.cancel().catch(() => {});
                throw fetchError('content size at ' + url + ' over limit: ' + size, 'max-size');
            }
            total += value.byteLength;
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
    } catch (err) {
        if (timedOut) throw fetchError('Response timeout while trying to fetch ' + url + ' (over ' + timeout + 'ms)', 'body-timeout');
        if (err && err.name === 'FetchError') throw err;
        if (err && err.name === 'AbortError') throw err;
        throw fetchError('Invalid response body while trying to fetch ' + url + ': ' + (err && err.message), 'system', err);
    } finally {
        if (timer) clearTimeout(timer);
    }
    return Buffer.concat(chunks);
}

function wrapResponse(res, size, timeout, url) {
    let pending = null;
    const body = () => {
        if (!pending) pending = readBody(res, size, timeout, url);
        return pending;
    };
    const wrapped = {
        async text() {
            return (await body()).toString('utf8');
        },
        async json() {
            return JSON.parse((await body()).toString('utf8'));
        },
        async arrayBuffer() {
            const buf = await body();
            return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
        async buffer() {
            return body();
        },
    };
    for (const key of ['ok', 'status', 'statusText', 'headers', 'url', 'redirected', 'type', 'bodyUsed']) {
        Object.defineProperty(wrapped, key, { enumerable: true, get() { return res[key]; } });
    }
    return wrapped;
}

async function nativeFetch(url, init) {
    if (typeof globalThis.fetch !== 'function') {
        throw new Error('global fetch is not available (needs Node 18 or newer)');
    }
    const src = init ? Object.assign({}, init) : {};
    const timeout = Number(src.timeout) > 0 ? Number(src.timeout) : 0;
    const size = Number(src.size) > 0 ? Number(src.size) : 0;
    delete src.timeout;
    delete src.size;
    delete src.compress;
    if (src.agent) {
        throw new Error('nativeFetch does not support the node-fetch agent option');
    }
    delete src.agent;

    let timer = null;
    let timedOut = false;
    let unlink = () => {};
    if (timeout > 0) {
        const controller = new AbortController();
        const userSignal = src.signal;
        if (userSignal) {
            if (userSignal.aborted) controller.abort(userSignal.reason);
            else {
                const onAbort = () => controller.abort(userSignal.reason);
                userSignal.addEventListener('abort', onAbort, { once: true });
                unlink = () => userSignal.removeEventListener('abort', onAbort);
            }
        }
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeout);
        src.signal = controller.signal;
    }

    let res;
    try {
        res = await globalThis.fetch(url, init ? src : undefined);
    } catch (err) {
        if (timedOut) throw fetchError('network timeout at: ' + urlText(url), 'request-timeout');
        throw err;
    } finally {
        if (timer) clearTimeout(timer);
        unlink();
    }
    if (!timeout && !size) return res;
    return wrapResponse(res, size, timeout, urlText(url));
}

module.exports = nativeFetch;
