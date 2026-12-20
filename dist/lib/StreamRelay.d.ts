import { type Logger } from 'yt-cast-receiver';
export default class StreamRelay {
    #private;
    constructor(logger: Logger);
    start(): Promise<void>;
    stop(): Promise<void>;
    /**
     * Returns the local URL that MPD should play instead of `url`.
     */
    register(url: string, info?: {
        mimeType?: string;
        contentLength?: number;
    }): string;
    pin(relayUrlOrId: string): void;
    unpin(relayUrlOrId: string): void;
    unregister(relayUrlOrId: string): void;
}
//# sourceMappingURL=StreamRelay.d.ts.map