import { type Logger } from 'yt-cast-receiver';
export default class StreamRelay {
    #private;
    constructor(logger: Logger);
    start(): Promise<void>;
    stop(): Promise<void>;
    register(url: string, info?: {
        mimeType?: string;
        contentLength?: number;
    }): string;
    unregister(relayUrlOrId: string): void;
}
//# sourceMappingURL=StreamRelay.d.ts.map