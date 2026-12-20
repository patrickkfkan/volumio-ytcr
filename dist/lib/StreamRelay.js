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
var _StreamRelay_instances, _StreamRelay_logger, _StreamRelay_server, _StreamRelay_port, _StreamRelay_entries, _StreamRelay_connections, _StreamRelay_handle, _StreamRelay_pipePiece, _StreamRelay_drained, _StreamRelay_getLength, _StreamRelay_fetchRange, _StreamRelay_parseRange;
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
 *
 * Only one piece is held in flight per connection; data is passed through as it
 * arrives, with backpressure from the client socket.
 */
const PIECE_SIZE = 1024 * 1024;
const PIECE_RETRIES = 2;
// Gives up on an upstream request that delivers nothing for this long (then retries).
const UPSTREAM_IDLE_TIMEOUT_MS = 15000;
const MAX_ENTRIES = 16;
class StreamRelay {
    constructor(logger) {
        _StreamRelay_instances.add(this);
        _StreamRelay_logger.set(this, void 0);
        _StreamRelay_server.set(this, null);
        _StreamRelay_port.set(this, 0);
        _StreamRelay_entries.set(this, new Map());
        _StreamRelay_connections.set(this, new Set());
        __classPrivateFieldSet(this, _StreamRelay_logger, logger, "f");
    }
    async start() {
        if (__classPrivateFieldGet(this, _StreamRelay_server, "f")) {
            return;
        }
        const server = http_1.default.createServer((req, res) => {
            __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_handle).call(this, req, res).catch((error) => {
                __classPrivateFieldGet(this, _StreamRelay_logger, "f").error('[ytcr] StreamRelay: request failed:', error instanceof Error ? error.message : error);
                if (!res.headersSent) {
                    res.writeHead(502);
                }
                res.destroy();
            });
        });
        server.listen(0, '127.0.0.1');
        await (0, events_1.once)(server, 'listening');
        __classPrivateFieldSet(this, _StreamRelay_server, server, "f");
        __classPrivateFieldSet(this, _StreamRelay_port, server.address().port, "f");
        __classPrivateFieldGet(this, _StreamRelay_logger, "f").info(`[ytcr] StreamRelay: listening on 127.0.0.1:${__classPrivateFieldGet(this, _StreamRelay_port, "f")}`);
    }
    async stop() {
        const server = __classPrivateFieldGet(this, _StreamRelay_server, "f");
        __classPrivateFieldSet(this, _StreamRelay_server, null, "f");
        __classPrivateFieldGet(this, _StreamRelay_entries, "f").clear();
        for (const ac of __classPrivateFieldGet(this, _StreamRelay_connections, "f")) {
            ac.abort();
        }
        __classPrivateFieldGet(this, _StreamRelay_connections, "f").clear();
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
    }
    /**
     * Returns the local URL that MPD should play instead of `url`.
     */
    register(url, info = {}) {
        if (!__classPrivateFieldGet(this, _StreamRelay_server, "f")) {
            throw Error('StreamRelay not started');
        }
        const id = (0, crypto_1.randomBytes)(12).toString('hex');
        __classPrivateFieldGet(this, _StreamRelay_entries, "f").set(id, { url, mimeType: info.mimeType, contentLength: info.contentLength });
        // MPD's queue only ever holds the current and the prefetched track.
        while (__classPrivateFieldGet(this, _StreamRelay_entries, "f").size > MAX_ENTRIES) {
            __classPrivateFieldGet(this, _StreamRelay_entries, "f").delete(__classPrivateFieldGet(this, _StreamRelay_entries, "f").keys().next().value);
        }
        return `http://127.0.0.1:${__classPrivateFieldGet(this, _StreamRelay_port, "f")}/${id}`;
    }
}
_StreamRelay_logger = new WeakMap(), _StreamRelay_server = new WeakMap(), _StreamRelay_port = new WeakMap(), _StreamRelay_entries = new WeakMap(), _StreamRelay_connections = new WeakMap(), _StreamRelay_instances = new WeakSet(), _StreamRelay_handle = async function _StreamRelay_handle(req, res) {
    const entry = __classPrivateFieldGet(this, _StreamRelay_entries, "f").get((req.url || '').slice(1));
    if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404);
        res.end();
        return;
    }
    const ac = new abort_controller_1.default();
    __classPrivateFieldGet(this, _StreamRelay_connections, "f").add(ac);
    res.on('close', () => {
        ac.abort();
        __classPrivateFieldGet(this, _StreamRelay_connections, "f").delete(ac);
    });
    if (entry.contentLength === undefined) {
        entry.contentLength = await __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_getLength).call(this, entry.url, ac);
    }
    const total = entry.contentLength;
    const requested = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_parseRange).call(this, req.headers.range, total);
    if (requested === 'unsatisfiable') {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
    }
    const range = requested || { start: 0, end: total - 1 };
    const headers = {
        'Content-Type': entry.mimeType?.split(';')[0] || 'application/octet-stream',
        'Content-Length': range.end - range.start + 1,
        'Accept-Ranges': 'bytes'
    };
    if (requested) {
        headers['Content-Range'] = `bytes ${range.start}-${range.end}/${total}`;
    }
    res.writeHead(requested ? 206 : 200, headers);
    if (req.method === 'HEAD') {
        res.end();
        return;
    }
    __classPrivateFieldGet(this, _StreamRelay_logger, "f").debug(`[ytcr] StreamRelay: serving bytes ${range.start}-${range.end}/${total}`);
    for (let pos = range.start; pos <= range.end && !ac.signal.aborted; pos += PIECE_SIZE) {
        const pieceEnd = Math.min(pos + PIECE_SIZE - 1, range.end);
        await __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_pipePiece).call(this, entry.url, pos, pieceEnd, res, ac);
    }
    if (!ac.signal.aborted) {
        res.end();
    }
}, _StreamRelay_pipePiece = async function _StreamRelay_pipePiece(url, start, end, res, ac) {
    let written = 0;
    for (let attempt = 0;; attempt++) {
        const from = start + written;
        const request = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_fetchRange).call(this, url, from, end, ac);
        try {
            const upstream = await request.response;
            if (upstream.status !== 206) {
                upstream.body.resume();
                throw Error(`upstream answered ${upstream.status} to bytes=${from}-${end}`);
            }
            for await (const chunk of upstream.body) {
                request.touch();
                if (ac.signal.aborted) {
                    return;
                }
                written += chunk.length;
                if (!res.write(chunk)) {
                    await __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_drained).call(this, res);
                }
            }
            if (start + written !== end + 1) {
                throw Error(`upstream ended at ${start + written - 1}, expected ${end}`);
            }
            return;
        }
        catch (error) {
            if (ac.signal.aborted) {
                return;
            }
            if (attempt >= PIECE_RETRIES) {
                throw error;
            }
            __classPrivateFieldGet(this, _StreamRelay_logger, "f").warn(`[ytcr] StreamRelay: ${error instanceof Error ? error.message : String(error)}; retrying`);
        }
        finally {
            request.done();
        }
    }
}, _StreamRelay_drained = function _StreamRelay_drained(res) {
    return new Promise((resolve) => {
        const done = () => {
            res.off('drain', done);
            res.off('close', done);
            resolve();
        };
        res.on('drain', done);
        res.on('close', done);
    });
}, _StreamRelay_getLength = async function _StreamRelay_getLength(url, ac) {
    const request = __classPrivateFieldGet(this, _StreamRelay_instances, "m", _StreamRelay_fetchRange).call(this, url, 0, 0, ac);
    const res = await request.response.finally(() => request.done());
    res.body.resume();
    const total = Number((res.headers.get('content-range') || '').split('/')[1]);
    if (res.status !== 206 || !Number.isFinite(total) || total <= 0) {
        throw Error(`cannot get stream length (upstream answered ${res.status})`);
    }
    return total;
}, _StreamRelay_fetchRange = function _StreamRelay_fetchRange(url, start, end, ac) {
    const requestAC = new abort_controller_1.default();
    const abort = () => requestAC.abort();
    ac.signal.addEventListener('abort', abort);
    let timer = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
    return {
        response: (0, node_fetch_1.default)(url, { headers: { Range: `bytes=${start}-${end}` }, signal: requestAC.signal }),
        touch: () => {
            clearTimeout(timer);
            timer = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
        },
        done: () => {
            clearTimeout(timer);
            ac.signal.removeEventListener('abort', abort);
        }
    };
}, _StreamRelay_parseRange = function _StreamRelay_parseRange(header, total) {
    const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
    if (!match || (match[1] === '' && match[2] === '')) {
        return null; // No range, or one we don't support: send the whole stream.
    }
    let start;
    let end;
    if (match[1] === '') { // Suffix range: last N bytes
        start = Math.max(total - Number(match[2]), 0);
        end = total - 1;
    }
    else {
        start = Number(match[1]);
        end = match[2] === '' ? total - 1 : Math.min(Number(match[2]), total - 1);
    }
    if (start >= total || start > end) {
        return 'unsatisfiable';
    }
    return { start, end };
};
exports.default = StreamRelay;
//# sourceMappingURL=StreamRelay.js.map