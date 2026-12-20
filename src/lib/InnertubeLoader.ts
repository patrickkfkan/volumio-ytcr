import Innertube from 'volumio-youtubei.js';
import { type Logger } from 'yt-cast-receiver';
import ytcr from './YTCRContext';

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

  #innertube: Innertube | null = null;
  #pendingPromise: Promise<InnertubeLoaderGetInstanceResult> | null = null;
  #logger: Logger | null = null;
  #onCreate?: (innertube: Innertube) => void;

  constructor(logger: Logger, onCreate?: (innertube: Innertube) => void) {
    this.#logger = logger;
    this.#onCreate = onCreate;
  }

  async getInstance(): Promise<InnertubeLoaderGetInstanceResult> {
    if (this.#innertube) {
      return {
        innertube: this.#innertube
      };
    }

    if (!this.#pendingPromise) {
      this.#pendingPromise = this.#createInstance();
      this.#pendingPromise.catch(() => {
        this.#pendingPromise = null;
      });
    }

    return this.#pendingPromise;
  }

  async #createInstance(): Promise<InnertubeLoaderGetInstanceResult> {
    this.#logger?.info('[ytcr] InnertubeLoader: creating Innertube instance...');
    try {
      const innertube = await Innertube.create({
        retrieve_player: false
      });
      this.#applyI18nConfigTo(innertube);
      if (this.#onCreate) {
        this.#onCreate(innertube);
      }
      this.#innertube = innertube;
      return {
        innertube
      };
    }
    finally {
      this.#pendingPromise = null;
    }
  }

  applyI18nConfig() {
    if (!this.#innertube) {
      return;
    }
    this.#applyI18nConfigTo(this.#innertube);
  }

  #applyI18nConfigTo(innertube: Innertube) {
    const region = ytcr.getConfigValue('region');
    const language = ytcr.getConfigValue('language');

    innertube.session.context.client.gl = region;
    innertube.session.context.client.hl = language;
  }
}
