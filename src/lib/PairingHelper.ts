import {type Logger} from 'yt-cast-receiver';
import type YouTubeCastReceiver from 'yt-cast-receiver';
import { Constants } from 'yt-cast-receiver';
import ytcr from './YTCRContext.js';

export default class PairingHelper {

  static #toastFetchingTimer: NodeJS.Timeout | null = null;
  static #cancelActive: (() => void) | null = null;

  static cancel() {
    const cancel = this.#cancelActive;
    this.#cancelActive = null;
    this.#cancelToastFetching();
    cancel?.();
  }

  static getManualPairingCode(receiver: YouTubeCastReceiver, logger: Logger): Promise<string | null> {
    this.cancel();
    if (!receiver || receiver.status !== Constants.STATUSES.RUNNING) {
      return Promise.resolve(null);
    }

    let timeout: NodeJS.Timeout | null = null;
    let settled = false;
    const service = receiver.getPairingCodeRequestService();
    const stopService = () => {
      this.#cancelToastFetching();
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
      service.stop();
      service.removeAllListeners();
    };

    if (service.status === Constants.STATUSES.RUNNING) {
      stopService();
    }

    return new Promise((resolve) => {
      const finish = (code: string | null): boolean => {
        if (settled) return false;
        settled = true;
        if (this.#cancelActive === cancel) this.#cancelActive = null;
        stopService();
        resolve(code);
        return true;
      };
      const cancel = () => finish(null);
      this.#cancelActive = cancel;

      service.on('request', () => {
        logger.debug('[ytcr] Obtaining manual pairing code...');
        this.#toastFetching();
      });

      service.on('response', (code: string) => {
        logger.debug('[ytcr] Obtained manual pairing code.');
        const segments = code.match(/.{1,3}/g);
        finish(segments ? segments.join(' ') : code);
      });

      service.on('error', (error: Error) => {
        if (!finish(null)) return;
        logger.error('[ytcr] Failed to obtain manual pairing code:', error);
        ytcr.toast('error', ytcr.getI18n('YTCR_FETCH_TV_CODE_ERR', error.message));
      });

      service.start();

      timeout = setTimeout(() => {
        if (!finish(null)) return;
        logger.error('[ytcr] Failed to obtain manual pairing code: timeout.');
        ytcr.toast('error', ytcr.getI18n('YTCR_FETCH_TV_CODE_ERR', 'timeout'));
      }, 10000);
    });
  }

  static #toastFetching() {
    this.#cancelToastFetching();
    this.#toastFetchingTimer = setTimeout(() => {
      ytcr.toast('info', ytcr.getI18n('YTCR_FETCHING_TV_CODE'));
    }, 4000);
  }

  static #cancelToastFetching() {
    if (this.#toastFetchingTimer) {
      clearTimeout(this.#toastFetchingTimer);
      this.#toastFetchingTimer = null;
    }
  }
}
