"use strict";
var __classPrivateFieldSet = (this && this.__classPrivateFieldSet) || function (receiver, state, value, kind, f) {
    if (kind === "m") throw new TypeError("Private method is not writable");
    if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a setter");
    if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
    return (kind === "a" ? f.call(receiver, value) : f ? f.value = value : state.set(receiver, value)), value;
};
var __classPrivateFieldGet = (this && this.__classPrivateFieldGet) || function (receiver, state, kind, f) {
    if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
    if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
var _StreamRelay_instances, _StreamRelay_logger, _StreamRelay_server, _StreamRelay_starting, _StreamRelay_stopping, _StreamRelay_port, _StreamRelay_entries, _StreamRelay_connections, _StreamRelay_sockets, _StreamRelay_handle, _StreamRelay_pipePiece, _StreamRelay_drained, _StreamRelay_getLength, _StreamRelay_fetchRange, _StreamRelay_parseContentRange, _StreamRelay_parseRange;
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const crypto_1 = require("crypto");
const events_1 = require("events");
const node_fetch_1 = __importDefault(require("node-fetch"));
const abort_controller_1 = __importDefault(require("abort-controller"));
/**
 * googlevideo.com serves bounded byte ranges at full speed, but a request without
 * a range (what MPD sends) is throttled to about 32 KB/s or answered with 403.
 * The relay gives MPD a local URL that behaves like a plain, seekable file: it
 * answers whole-file and open-ended range requests by fetching the stream from
 * YouTube in bounded pieces and writing them out in sequence.
 */
const PIECE_SIZE = 1024 * 1024;
const PIECE_RETRIES = 2;
const UPSTREAM_IDLE_TIMEOUT_MS = 15000;
const MAX_ENTRIES = 16;
const isPositiveLength = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const safeErrorMessage = (error) => (error instanceof Error ? error.message : String(error)).replace(/(https?:\/\/[^\s?,"')]+)\?[^\s,"')]+/g, '$1?[redacted]');
class StreamRelay {
    constructor(logger) {
        _StreamRelay_instances.add(this);
        _StreamRelay_logger.set(this, void 0);
        _StreamRelay_server.set(this, null);
        _StreamRelay_starting.set(this, null);
        _StreamRelay_stopping.set(this, false);
        _StreamRelay_port.set(this, 0);
        _StreamRelay_entries.set(this, new Map());
        _StreamRelay_connections.set(this, new Set());
        _StreamRelay_sockets.set(this, new Set());
        __classPrivateFieldSet(this, _StreamRelay_logger, logger, "f");
    }
    async start() {
        if (__classPrivateFieldGet(this, _StreamRelay_starting, "f")) {
            await __classPrivateFieldGet(this, _StreamRelay_starting, "f");
        }
        if (__classPrivateFieldGet(this, _StreamRelay_server, "f")) {
            return;
        }
        __classPrivateFieldSet(this, _StreamRelay_stopping, false, "f");
        const server = http_1.default.createServer((req, res) => {
            __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_handle).call(this, req, res).catch((error) => {
                __classPrivateFieldGet(this, _StreamRelay_logger, "f").error('[ytcr] StreamRelay: request failed:', safeErrorMessage(error));
                if (!res.headersSent && !res.destroyed && !res.writableEnded) {
                    res.writeHead(502);
                    res.end();
                }
                else if (!res.destroyed) {
                    res.destroy();
                }
            });
        });
        server.on('connection', (socket) => {
            __classPrivateFieldGet(this, _StreamRelay_sockets, "f").add(socket);
            socket.once('close', () => __classPrivateFieldGet(this, _StreamRelay_sockets, "f").delete(socket));
        });
        const startPromise = (async () => {
            server.listen(0, '127.0.0.1');
            await (0, events_1.once)(server, 'listening');
            if (__classPrivateFieldGet(this, _StreamRelay_stopping, "f")) {
                for (const s of __classPrivateFieldGet(this, _StreamRelay_sockets, "f"))
                    s.destroy();
                await new Promise((resolve) => server.close(resolve));
                return;
            }
            __classPrivateFieldSet(this, _StreamRelay_server, server, "f");
            __classPrivateFieldSet(this, _StreamRelay_port, server.address().port, "f");
            __classPrivateFieldGet(this, _StreamRelay_logger, "f").info(`[ytcr] StreamRelay: listening on 127.0.0.1:${__classPrivateFieldGet(this, _StreamRelay_port, "f")}`);
        })();
        __classPrivateFieldSet(this, _StreamRelay_starting, startPromise, "f");
        try {
            await startPromise;
        }
        finally {
            if (__classPrivateFieldGet(this, _StreamRelay_starting, "f") === startPromise) {
                __classPrivateFieldSet(this, _StreamRelay_starting, null, "f");
            }
        }
    }
    async stop() {
        __classPrivateFieldSet(this, _StreamRelay_stopping, true, "f");
        if (__classPrivateFieldGet(this, _StreamRelay_starting, "f")) {
            await __classPrivateFieldGet(this, _StreamRelay_starting, "f").catch(() => undefined);
        }
        const server = __classPrivateFieldGet(this, _StreamRelay_server, "f");
        __classPrivateFieldSet(this, _StreamRelay_server, null, "f");
        __classPrivateFieldSet(this, _StreamRelay_port, 0, "f");
        __classPrivateFieldGet(this, _StreamRelay_entries, "f").clear();
        for (const ac of __classPrivateFieldGet(this, _StreamRelay_connections, "f"))
            ac.abort();
        __classPrivateFieldGet(this, _StreamRelay_connections, "f").clear();
        for (const s of __classPrivateFieldGet(this, _StreamRelay_sockets, "f"))
            s.destroy();
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        __classPrivateFieldSet(this, _StreamRelay_stopping, false, "f");
    }
    register(url, info = {}) {
        if (!__classPrivateFieldGet(this, _StreamRelay_server, "f")) {
            throw Error('StreamRelay not started');
        }
        const id = (0, crypto_1.randomBytes)(12).toString('hex');
        const contentLength = isPositiveLength(info.contentLength) ? info.contentLength : undefined;
        __classPrivateFieldGet(this, _StreamRelay_entries, "f").set(id, { url, mimeType: info.mimeType, contentLength });
        if (__classPrivateFieldGet(this, _StreamRelay_entries, "f").size > MAX_ENTRIES) {
            const oldest = __classPrivateFieldGet(this, _StreamRelay_entries, "f").keys().next().value;
            if (oldest !== undefined)
                __classPrivateFieldGet(this, _StreamRelay_entries, "f").delete(oldest);
        }
        return `http://127.0.0.1:${__classPrivateFieldGet(this, _StreamRelay_port, "f")}/${id}`;
    }
    unregister(relayUrlOrId) {
        const slash = relayUrlOrId.lastIndexOf('/');
        __classPrivateFieldGet(this, _StreamRelay_entries, "f").delete(slash >= 0 ? relayUrlOrId.slice(slash + 1) : relayUrlOrId);
    }
}
_StreamRelay_logger = new WeakMap(), _StreamRelay_server = new WeakMap(), _StreamRelay_starting = new WeakMap(), _StreamRelay_stopping = new WeakMap(), _StreamRelay_port = new WeakMap(), _StreamRelay_entries = new WeakMap(), _StreamRelay_connections = new WeakMap(), _StreamRelay_sockets = new WeakMap(), _StreamRelay_instances = new WeakSet(), _StreamRelay_handle = async function _StreamRelay_handle(req, res) {
    const entry = __classPrivateFieldGet(this, _StreamRelay_entries, "f").get((req.url || '').slice(1));
    if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404);
        res.end();
        return;
    }
    const ac = new abort_controller_1.default();
    __classPrivateFieldGet(this, _StreamRelay_connections, "f").add(ac);
    let cleanedUp = false;
    const cleanup = (abort) => {
        if (cleanedUp)
            return;
        cleanedUp = true;
        __classPrivateFieldGet(this, _StreamRelay_connections, "f").delete(ac);
        if (abort)
            ac.abort();
    };
    res.once('finish', () => cleanup(false));
    res.once('close', () => cleanup(!res.writableEnded));
    try {
        if (!isPositiveLength(entry.contentLength)) {
            entry.contentLength = await __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_getLength).call(this, entry.url, ac);
        }
        if (ac.signal.aborted || res.destroyed)
            return;
        const total = entry.contentLength;
        const contentType = entry.mimeType?.split(';')[0] || 'application/octet-stream';
        if (req.method === 'HEAD') {
            res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': total, 'Accept-Ranges': 'bytes' });
            res.end();
            return;
        }
        const requested = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_parseRange).call(this, req.headers.range, total);
        if (requested === 'unsatisfiable') {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
        }
        const range = requested || { start: 0, end: total - 1 };
        const headers = {
            'Content-Type': contentType,
            'Content-Length': range.end - range.start + 1,
            'Accept-Ranges': 'bytes',
            ...(requested ? { 'Content-Range': `bytes ${range.start}-${range.end}/${total}` } : {})
        };
        let headersCommitted = false;
        const commitHeaders = () => {
            if (!headersCommitted && !ac.signal.aborted && !res.destroyed && !res.writableEnded) {
                headersCommitted = true;
                res.writeHead(requested ? 206 : 200, headers);
            }
        };
        __classPrivateFieldGet(this, _StreamRelay_logger, "f").debug(`[ytcr] StreamRelay: serving bytes ${range.start}-${range.end}/${total}`);
        for (let pos = range.start; pos <= range.end && !ac.signal.aborted; pos += PIECE_SIZE) {
            await __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_pipePiece).call(this, entry.url, pos, Math.min(pos + PIECE_SIZE - 1, range.end), total, res, ac, commitHeaders);
        }
        if (!ac.signal.aborted && !res.destroyed && !res.writableEnded) {
            res.end();
        }
    }
    finally {
        cleanup(false);
    }
}, _StreamRelay_pipePiece = async function _StreamRelay_pipePiece(url, start, end, total, res, ac, commitHeaders) {
    let written = 0;
    const expectedTotal = end - start + 1;
    for (let attempt = 0;; attempt++) {
        const from = start + written;
        if (from > end)
            return;
        const request = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_fetchRange).call(this, url, from, end, ac);
        let upstreamBody = null;
        try {
            const upstream = await request.response;
            upstreamBody = upstream.body;
            if (upstream.status !== 206) {
                throw Error(`upstream answered ${upstream.status} to bytes=${from}-${end}`);
            }
            const cr = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_parseContentRange).call(this, upstream.headers.get('content-range'));
            if (!cr || cr.start !== from || cr.end < from || cr.end > end || (cr.total !== null && cr.total !== total)) {
                throw Error(`unexpected Content-Range (${upstream.headers.get('content-range') || 'missing'}) for bytes=${from}-${end}/${total}`);
            }
            const declaredLen = cr.end - cr.start + 1;
            let attemptWritten = 0;
            for await (const chunk of upstream.body) {
                request.touch();
                if (ac.signal.aborted || res.destroyed || res.writableEnded) {
                    request.abort();
                    upstreamBody?.destroy?.();
                    return;
                }
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                if (buf.length === 0)
                    continue;
                if (attemptWritten + buf.length > declaredLen || written + buf.length > expectedTotal) {
                    throw Error(`upstream exceeded declared byte range (${attemptWritten + buf.length} > ${declaredLen})`);
                }
                commitHeaders();
                attemptWritten += buf.length;
                written += buf.length;
                if (!res.write(buf)) {
                    request.pauseTimer();
                    await __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_drained).call(this, res, ac);
                    if (ac.signal.aborted || res.destroyed || res.writableEnded) {
                        request.abort();
                        upstreamBody?.destroy?.();
                        return;
                    }
                    request.touch();
                }
            }
            if (start + written !== end + 1) {
                throw Error(`upstream ended at ${start + written - 1}, expected ${end}`);
            }
            return;
        }
        catch (error) {
            request.abort();
            upstreamBody?.destroy?.();
            if (ac.signal.aborted || res.destroyed)
                return;
            if (attempt >= PIECE_RETRIES)
                throw error;
            __classPrivateFieldGet(this, _StreamRelay_logger, "f").warn(`[ytcr] StreamRelay: ${safeErrorMessage(error)}; retrying`);
        }
        finally {
            request.done();
        }
    }
}, _StreamRelay_drained = function _StreamRelay_drained(res, ac) {
    if (ac.signal.aborted || res.destroyed)
        return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => {
            res.off('drain', done);
            res.off('close', done);
            ac.signal.removeEventListener('abort', done);
            resolve();
        };
        res.on('drain', done);
        res.on('close', done);
        ac.signal.addEventListener('abort', done);
    });
}, _StreamRelay_getLength = async function _StreamRelay_getLength(url, ac) {
    const request = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_fetchRange).call(this, url, 0, 0, ac);
    let body = null;
    try {
        const res = await request.response;
        body = res.body;
        const crHeader = res.headers.get('content-range');
        request.abort();
        body?.destroy?.();
        const cr = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_parseContentRange).call(this, crHeader);
        if (res.status !== 206 || !cr || cr.start !== 0 || cr.end !== 0 || !isPositiveLength(cr.total)) {
            throw Error(`cannot get stream length (upstream answered ${res.status}, Content-Range ${crHeader || 'missing'})`);
        }
        return cr.total;
    }
    catch (error) {
        request.abort();
        body?.destroy?.();
        throw error;
    }
    finally {
        request.done();
    }
}, _StreamRelay_fetchRange = function _StreamRelay_fetchRange(url, start, end, ac) {
    const requestAC = new abort_controller_1.default();
    const abort = () => requestAC.abort();
    ac.signal.addEventListener('abort', abort);
    let timer = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
    const clearTimer = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    };
    return {
        response: (0, node_fetch_1.default)(url, { headers: { Range: `bytes=${start}-${end}` }, signal: requestAC.signal }),
        touch: () => {
            clearTimer();
            timer = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
        },
        pauseTimer: clearTimer,
        abort: () => {
            clearTimer();
            requestAC.abort();
        },
        done: () => {
            clearTimer();
            ac.signal.removeEventListener('abort', abort);
        }
    };
}, _StreamRelay_parseContentRange = function _StreamRelay_parseContentRange(header) {
    const m = header ? (/^bytes (\d+)-(\d+)\/(\d+|\*)$/i).exec(header.trim()) : null;
    if (!m)
        return null;
    const start = Number(m[1]), end = Number(m[2]), total = m[3] === '*' ? null : Number(m[3]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || (total !== null && !Number.isSafeInteger(total)))
        return null;
    return { start, end, total };
}, _StreamRelay_parseRange = function _StreamRelay_parseRange(header, total) {
    const m = header ? (/^bytes=(\d*)-(\d*)$/i).exec(header.trim()) : null;
    if (!m || (m[1] === '' && m[2] === ''))
        return null;
    let start, end;
    if (m[1] === '') {
        const suffix = Number(m[2]);
        if (!Number.isSafeInteger(suffix) || suffix <= 0)
            return 'unsatisfiable';
        start = Math.max(total - suffix, 0);
        end = total - 1;
    }
    else {
        start = Number(m[1]);
        end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
    }
    return !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= total || start > end ? 'unsatisfiable' : { start, end };
};
exports.default = StreamRelay;
//# sourceMappingURL=StreamRelay.js.map