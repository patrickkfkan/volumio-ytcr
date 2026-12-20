import http from 'http';
import type net from 'net';
import { randomBytes } from 'crypto';
import { once } from 'events';
import fetch from 'node-fetch';
import AbortController from 'abort-controller';
import { type Logger } from 'yt-cast-receiver';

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

interface RelayEntry {
  url: string;
  mimeType?: string;
  contentLength?: number;
}

interface ByteRange {
  start: number;
  end: number; // inclusive
}

const isPositiveLength = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

const safeErrorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/(https?:\/\/[^\s?,"')]+)\?[^\s,"')]+/g, '$1?[redacted]');

export default class StreamRelay {

  #logger: Logger;
  #server: http.Server | null = null;
  #starting: Promise<void> | null = null;
  #stopping = false;
  #port = 0;
  #entries = new Map<string, RelayEntry>();
  #connections = new Set<AbortController>();
  #sockets = new Set<net.Socket>();

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  async start() {
    if (this.#starting) {
      await this.#starting;
    }
    if (this.#server) {
      return;
    }
    this.#stopping = false;
    const server = http.createServer((req, res) => {
      this.#handle(req, res).catch((error: unknown) => {
        this.#logger.error('[ytcr] StreamRelay: request failed:', safeErrorMessage(error));
        if (!res.headersSent && !res.destroyed && !res.writableEnded) {
          res.writeHead(502);
          res.end();
        }
        else if (!res.destroyed) {
          res.destroy();
        }
      });
    });
    server.on('connection', (socket: net.Socket) => {
      this.#sockets.add(socket);
      socket.once('close', () => this.#sockets.delete(socket));
    });

    const startPromise = (async () => {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      if (this.#stopping) {
        for (const s of this.#sockets) s.destroy();
        await new Promise((resolve) => server.close(resolve));
        return;
      }
      this.#server = server;
      this.#port = (server.address() as { port: number }).port;
      this.#logger.info(`[ytcr] StreamRelay: listening on 127.0.0.1:${this.#port}`);
    })();

    this.#starting = startPromise;
    try {
      await startPromise;
    }
    finally {
      if (this.#starting === startPromise) {
        this.#starting = null;
      }
    }
  }

  async stop() {
    this.#stopping = true;
    if (this.#starting) {
      await this.#starting.catch(() => undefined);
    }
    const server = this.#server;
    this.#server = null;
    this.#port = 0;
    this.#entries.clear();
    for (const ac of this.#connections) ac.abort();
    this.#connections.clear();
    for (const s of this.#sockets) s.destroy();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    this.#stopping = false;
  }

  register(url: string, info: { mimeType?: string, contentLength?: number } = {}): string {
    if (!this.#server) {
      throw Error('StreamRelay not started');
    }
    const id = randomBytes(12).toString('hex');
    const contentLength = isPositiveLength(info.contentLength) ? info.contentLength : undefined;
    this.#entries.set(id, { url, mimeType: info.mimeType, contentLength });
    if (this.#entries.size > MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    return `http://127.0.0.1:${this.#port}/${id}`;
  }

  unregister(relayUrlOrId: string) {
    const slash = relayUrlOrId.lastIndexOf('/');
    this.#entries.delete(slash >= 0 ? relayUrlOrId.slice(slash + 1) : relayUrlOrId);
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const entry = this.#entries.get((req.url || '').slice(1));
    if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404);
      res.end();
      return;
    }

    const ac = new AbortController();
    this.#connections.add(ac);
    let cleanedUp = false;
    const cleanup = (abort: boolean) => {
      if (cleanedUp) return;
      cleanedUp = true;
      this.#connections.delete(ac);
      if (abort) ac.abort();
    };
    res.once('finish', () => cleanup(false));
    res.once('close', () => cleanup(!res.writableEnded));

    try {
      if (!isPositiveLength(entry.contentLength)) {
        entry.contentLength = await this.#getLength(entry.url, ac);
      }
      if (ac.signal.aborted || res.destroyed) return;
      const total = entry.contentLength;
      const contentType = entry.mimeType?.split(';')[0] || 'application/octet-stream';

      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': total, 'Accept-Ranges': 'bytes' });
        res.end();
        return;
      }

      const requested = this.#parseRange(req.headers.range, total);
      if (requested === 'unsatisfiable') {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const range = requested || { start: 0, end: total - 1 };
      const headers: http.OutgoingHttpHeaders = {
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

      this.#logger.debug(`[ytcr] StreamRelay: serving bytes ${range.start}-${range.end}/${total}`);

      for (let pos = range.start; pos <= range.end && !ac.signal.aborted; pos += PIECE_SIZE) {
        await this.#pipePiece(entry.url, pos, Math.min(pos + PIECE_SIZE - 1, range.end), total, res, ac, commitHeaders);
      }
      if (!ac.signal.aborted && !res.destroyed && !res.writableEnded) {
        res.end();
      }
    }
    finally {
      cleanup(false);
    }
  }

  async #pipePiece(
    url: string,
    start: number,
    end: number,
    total: number,
    res: http.ServerResponse,
    ac: AbortController,
    commitHeaders: () => void
  ) {
    let written = 0;
    const expectedTotal = end - start + 1;
    for (let attempt = 0; ; attempt++) {
      const from = start + written;
      if (from > end) return;
      const request = this.#fetchRange(url, from, end, ac);
      let upstreamBody: any = null;
      try {
        const upstream = await request.response;
        upstreamBody = upstream.body;
        if (upstream.status !== 206) {
          throw Error(`upstream answered ${upstream.status} to bytes=${from}-${end}`);
        }
        const cr = this.#parseContentRange(upstream.headers.get('content-range'));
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
          if (buf.length === 0) continue;
          if (attemptWritten + buf.length > declaredLen || written + buf.length > expectedTotal) {
            throw Error(`upstream exceeded declared byte range (${attemptWritten + buf.length} > ${declaredLen})`);
          }
          commitHeaders();
          attemptWritten += buf.length;
          written += buf.length;
          if (!res.write(buf)) {
            request.pauseTimer();
            await this.#drained(res, ac);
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
      catch (error: unknown) {
        request.abort();
        upstreamBody?.destroy?.();
        if (ac.signal.aborted || res.destroyed) return;
        if (attempt >= PIECE_RETRIES) throw error;
        this.#logger.warn(`[ytcr] StreamRelay: ${safeErrorMessage(error)}; retrying`);
      }
      finally {
        request.done();
      }
    }
  }

  #drained(res: http.ServerResponse, ac: AbortController) {
    if (ac.signal.aborted || res.destroyed) return Promise.resolve();
    return new Promise<void>((resolve) => {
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
  }

  async #getLength(url: string, ac: AbortController): Promise<number> {
    const request = this.#fetchRange(url, 0, 0, ac);
    let body: any = null;
    try {
      const res = await request.response;
      body = res.body;
      const crHeader = res.headers.get('content-range');
      request.abort();
      body?.destroy?.();
      const cr = this.#parseContentRange(crHeader);
      if (res.status !== 206 || !cr || cr.start !== 0 || cr.end !== 0 || !isPositiveLength(cr.total)) {
        throw Error(`cannot get stream length (upstream answered ${res.status}, Content-Range ${crHeader || 'missing'})`);
      }
      return cr.total;
    }
    catch (error: unknown) {
      request.abort();
      body?.destroy?.();
      throw error;
    }
    finally {
      request.done();
    }
  }

  #fetchRange(url: string, start: number, end: number, ac: AbortController) {
    const requestAC = new AbortController();
    const abort = () => requestAC.abort();
    ac.signal.addEventListener('abort', abort);
    let timer: NodeJS.Timeout | null = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return {
      response: fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: requestAC.signal as any }),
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
  }

  #parseContentRange(header: string | null): { start: number, end: number, total: number | null } | null {
    const m = header ? (/^bytes (\d+)-(\d+)\/(\d+|\*)$/i).exec(header.trim()) : null;
    if (!m) return null;
    const start = Number(m[1]), end = Number(m[2]), total = m[3] === '*' ? null : Number(m[3]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || (total !== null && !Number.isSafeInteger(total))) return null;
    return { start, end, total };
  }

  #parseRange(header: string | undefined, total: number): ByteRange | null | 'unsatisfiable' {
    const m = header ? (/^bytes=(\d*)-(\d*)$/i).exec(header.trim()) : null;
    if (!m || (m[1] === '' && m[2] === '')) return null;
    let start: number, end: number;
    if (m[1] === '') {
      const suffix = Number(m[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
      start = Math.max(total - suffix, 0);
      end = total - 1;
    }
    else {
      start = Number(m[1]);
      end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
    }
    return !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= total || start > end ? 'unsatisfiable' : { start, end };
  }
}
