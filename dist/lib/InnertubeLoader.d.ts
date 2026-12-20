import Innertube from 'volumio-youtubei.js';
import { type Logger } from 'yt-cast-receiver';
export interface InnertubeLoaderGetInstanceResult {
    innertube: Innertube;
}
/**
 * Creates the Innertube instance without the player script and without a po_token:
 * the stream URLs used by this plugin (VISIONOS client, HLS manifests for livestreams)
 * need neither deciphering nor a PO token. Fetching and analysing the player script
 * takes about 15 s of CPU and 300 MB of memory per instance on Node 14.
 */
export default class InnertubeLoader {
    #private;
    constructor(logger: Logger, onCreate?: (innertube: Innertube) => void);
    getInstance(): Promise<InnertubeLoaderGetInstanceResult>;
    applyI18nConfig(innertube?: Innertube | null): void;
}
//# sourceMappingURL=InnertubeLoader.d.ts.map