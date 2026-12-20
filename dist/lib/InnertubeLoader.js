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
var _InnertubeLoader_instances, _InnertubeLoader_innertube, _InnertubeLoader_pendingPromise, _InnertubeLoader_logger, _InnertubeLoader_onCreate, _InnertubeLoader_createInstance, _InnertubeLoader_applyI18nConfigTo;
Object.defineProperty(exports, "__esModule", { value: true });
const volumio_youtubei_js_1 = __importDefault(require("volumio-youtubei.js"));
const YTCRContext_1 = __importDefault(require("./YTCRContext"));
/**
 * Creates the Innertube instance without the player script and without a po_token:
 * the stream URLs used by this plugin (VISIONOS client, HLS manifests for livestreams)
 * need neither deciphering nor a PO token. Fetching and analysing the player script
 * takes about 15 s of CPU and 300 MB of memory per instance on Node 14.
 */
class InnertubeLoader {
    constructor(logger, onCreate) {
        _InnertubeLoader_instances.add(this);
        _InnertubeLoader_innertube.set(this, null);
        _InnertubeLoader_pendingPromise.set(this, null);
        _InnertubeLoader_logger.set(this, null);
        _InnertubeLoader_onCreate.set(this, void 0);
        __classPrivateFieldSet(this, _InnertubeLoader_logger, logger, "f");
        __classPrivateFieldSet(this, _InnertubeLoader_onCreate, onCreate, "f");
    }
    async getInstance() {
        if (__classPrivateFieldGet(this, _InnertubeLoader_innertube, "f")) {
            return {
                innertube: __classPrivateFieldGet(this, _InnertubeLoader_innertube, "f")
            };
        }
        if (!__classPrivateFieldGet(this, _InnertubeLoader_pendingPromise, "f")) {
            __classPrivateFieldSet(this, _InnertubeLoader_pendingPromise, __classPrivateFieldGet(this, _InnertubeLoader_instances, "m", _InnertubeLoader_createInstance).call(this), "f");
            __classPrivateFieldGet(this, _InnertubeLoader_pendingPromise, "f").catch(() => {
                __classPrivateFieldSet(this, _InnertubeLoader_pendingPromise, null, "f");
            });
        }
        return __classPrivateFieldGet(this, _InnertubeLoader_pendingPromise, "f");
    }
    applyI18nConfig() {
        if (!__classPrivateFieldGet(this, _InnertubeLoader_innertube, "f")) {
            return;
        }
        __classPrivateFieldGet(this, _InnertubeLoader_instances, "m", _InnertubeLoader_applyI18nConfigTo).call(this, __classPrivateFieldGet(this, _InnertubeLoader_innertube, "f"));
    }
}
_InnertubeLoader_innertube = new WeakMap(), _InnertubeLoader_pendingPromise = new WeakMap(), _InnertubeLoader_logger = new WeakMap(), _InnertubeLoader_onCreate = new WeakMap(), _InnertubeLoader_instances = new WeakSet(), _InnertubeLoader_createInstance = async function _InnertubeLoader_createInstance() {
    __classPrivateFieldGet(this, _InnertubeLoader_logger, "f")?.info('[ytcr] InnertubeLoader: creating Innertube instance...');
    try {
        const innertube = await volumio_youtubei_js_1.default.create({
            retrieve_player: false
        });
        __classPrivateFieldGet(this, _InnertubeLoader_instances, "m", _InnertubeLoader_applyI18nConfigTo).call(this, innertube);
        if (__classPrivateFieldGet(this, _InnertubeLoader_onCreate, "f")) {
            __classPrivateFieldGet(this, _InnertubeLoader_onCreate, "f").call(this, innertube);
        }
        __classPrivateFieldSet(this, _InnertubeLoader_innertube, innertube, "f");
        return {
            innertube
        };
    }
    finally {
        __classPrivateFieldSet(this, _InnertubeLoader_pendingPromise, null, "f");
    }
}, _InnertubeLoader_applyI18nConfigTo = function _InnertubeLoader_applyI18nConfigTo(innertube) {
    const region = YTCRContext_1.default.getConfigValue('region');
    const language = YTCRContext_1.default.getConfigValue('language');
    innertube.session.context.client.gl = region;
    innertube.session.context.client.hl = language;
};
exports.default = InnertubeLoader;
//# sourceMappingURL=InnertubeLoader.js.map