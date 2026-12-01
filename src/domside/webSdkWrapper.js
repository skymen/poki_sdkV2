import { addScript, preventWeirdInputs } from "./utils.js";
import { listen, dispatch, listenOnce } from "./eventDispatcher.js";

preventWeirdInputs();

let sdk;
let currentSdk = null;
let enabled = false;
const sdkContext = {
  hasUserInteracted: false,
  pendingGameplayStart: false,
  gameplayStarted: false,
  submitScore: () => {},
};

// Track the first user interaction from page load, so the first gameplay start
// can be held back until the player has interacted.
function onFirstUserInteraction() {
  if (sdkContext.hasUserInteracted) return;
  sdkContext.hasUserInteracted = true;
  document.removeEventListener("pointerdown", onFirstUserInteraction, true);
  document.removeEventListener("keydown", onFirstUserInteraction, true);
  dispatch("userInteracted");
}
document.addEventListener("pointerdown", onFirstUserInteraction, true);
document.addEventListener("keydown", onFirstUserInteraction, true);

let supportedNetworks = [
  {
    name: "Poki",
    get sdk() {
      return globalThis.PokiSDK;
    },
    scriptSrc: "//game-cdn.poki.com/scripts/v2/poki-sdk.js",
    hasAds: true,
    noInterstitial: false,
    noRewarded: false,
    hasBanner: false,
    hasAccounts: true,
    hasToken: true,
    enableOnlyInProduction: false,
    implementation: {
      account: {
        login() {
          return sdk.login();
        },
        getUser() {
          return sdk.getUser();
        },
        getToken() {
          return sdk.getToken();
        },
      },
      //async preInit(debug = false) {},
      init(debug = false, data) {
        return new Promise((resolve) => {
          sdk
            .init({
              submitScore: cb => {
                sdkContext.submitScore = cb;
              },
            })
            .then(() => {
              resolve();
            })
            .catch(() => {
              resolve();
            });
          sdk.setDebug(debug);
        });
      },
      setUpEventListeners(debug, data) {
        let lastBeaconTime = 0;
        let maxBeacons = data.poki_maxBeacons || 6;
        let beaconInterval = data.poki_beaconInterval || 60;
        const beacon = (type) => {
          if (data.poki_gameId && data.poki_doBeacon) {
            let currentTime = Date.now();
            if (
              currentTime - lastBeaconTime < beaconInterval * 1000 ||
              maxBeacons <= 0
            )
              return;

            lastBeaconTime = currentTime;
            maxBeacons--;

            navigator.sendBeacon(
              `https://leveldata.poki.io/${type}`,
              data.poki_gameId,
            );
          }
        };

        listen("loadingStart", () => {
          sdk.gameLoadingStart();
        });
        listen("loadingEnd", () => {
          sdk.gameLoadingFinished();
          beacon("loadingEnd");
        });
        const startGameplay = () => {
          sdkContext.gameplayStarted = true;
          sdk.gameplayStart();
        };
        listen("userInteracted", () => {
          if (!sdkContext.pendingGameplayStart || sdkContext.gameplayStarted)
            return;
          sdkContext.pendingGameplayStart = false;
          startGameplay();
          console.log("[Poki] Triggered delayed gameplay start");
        });
        listen("gameplayStart", () => {
          beacon("gameplayStart");
          if (sdkContext.gameplayStarted) return;

          // If user hasn't interacted yet, delay gameplay start
          if (
            !sdkContext.hasUserInteracted &&
            data.poki_autoDelayGameplayStart
          ) {
            if (!sdkContext.pendingGameplayStart)
              console.log(
                "[Poki] Delaying gameplay start until the first user interaction",
              );
            sdkContext.pendingGameplayStart = true;
            return;
          }

          startGameplay();
        });
        listen("gameplayStop", () => {
          beacon("gameplayStop");
          sdkContext.pendingGameplayStart = false;
          if (!sdkContext.gameplayStarted) return;
          sdkContext.gameplayStarted = false;
          sdk.gameplayStop();
        });
        listen("interstitial", () => {
          beacon("interstitial");
          let lastRequestedAd = sdkContext.lastRequestedAd;
          sdk
            .commercialBreak(() => {
              dispatch("adStarted", lastRequestedAd);
            })
            .then(() => {
              dispatch("interstitialEnd", true);
            });
        });
        listen("rewarded", (size) => {
          beacon("rewarded");
          let lastRequestedAd = sdkContext.lastRequestedAd;
          sdk
            .rewardedBreak({
              size: size || "small",
              onStart: () => {
                dispatch("adStarted", lastRequestedAd);
              },
            })
            .then((success) => {
              dispatch("rewardedEnd", success);
            });
        });
        // Poki reserves "/" (event paths) and "^" (funnel keys) in measure() values
        const toMeasureValue = (value, field) => {
          const str = String(value ?? "");
          const cleaned = str.replace(/[\/^]/g, "-");
          if (cleaned !== str)
            console.warn(
              `[Poki] "/" and "^" are reserved in event ${field} values, sending "${cleaned}" instead of "${str}"`,
            );
          return cleaned;
        };
        listen("analyticsEvent", (category, what, action) => {
          category = toMeasureValue(category, "category");
          what = toMeasureValue(what, "what");
          action = toMeasureValue(action, "action");
          beacon(`${category}_${action}`);
          sdk.measure(category, what, action);
        });
        listen("movePill", (topPercent, topPx) => {
          if (sdk && sdk.movePill) {
            sdk.movePill(topPercent, topPx);
          }
        });
        listen("openExternalLink", (url) => {
          if (sdk && sdk.openExternalLink) {
            sdk.openExternalLink(url);
          } else {
            window.open(url, "_blank");
          }
        });
        listen("submitScore", (name, score) => {
          sdkContext.submitScore(name, score);
        });
      },
    },
  },
];

const Wrapper = {
  get enabled() {
    return enabled;
  },
  get currentSdk() {
    return currentSdk;
  },
  init(name, debug = false, data = {}) {
    return new Promise(async (resolve) => {
      currentSdk = supportedNetworks.find(
        (x) => x.name.toLowerCase() === name.toLowerCase(),
      );
      if (currentSdk) {
        enabled = true;
        if (currentSdk.enableOnlyInProduction && debug) {
          enabled = false;
          resolve();
        } else {
          if (currentSdk.implementation.preInit)
            await currentSdk.implementation.preInit(debug, data);
          if (currentSdk.scriptSrc) {
            const onInit = async () => {
              sdk = currentSdk.sdk;
              currentSdk.implementation.setUpEventListeners(debug, data);
              if (currentSdk.implementation.init)
                await currentSdk.implementation.init(debug, data);

              Wrapper.loadingStart();
              resolve();
            };

            if (currentSdk.scriptSrc instanceof Array) {
              await Promise.all(
                currentSdk.scriptSrc.map(
                  (src) =>
                    new Promise((resolve) => {
                      addScript(src, currentSdk.name + "-jssdk", resolve);
                    }),
                ),
              );
              onInit();
            } else {
              addScript(
                currentSdk.scriptSrc,
                currentSdk.name + "-jssdk",
                onInit,
              );
            }
          } else {
            resolve();
          }
        }
      } else {
        resolve();
      }
    });
  },
  loadingStart() {
    dispatch("loadingStart");
    dispatch("loadingProgress", 0);
  },
  loadingEnd() {
    dispatch("loadingProgress", 100);
    dispatch("loadingEnd");
  },
  gameplayStart() {
    dispatch("gameplayStart");
  },
  gameplayStop() {
    dispatch("gameplayStop");
  },
  levelStart(level) {
    dispatch("levelStart", level);
  },
  replayLevel(level) {
    dispatch("replayLevel", level);
  },
  onUnlockAllLevels(fn) {
    window.unlockAllLevels = fn;
  },
  interstitial() {
    sdkContext.lastRequestedAd = "interstitial";
    if (!currentSdk || !currentSdk.hasAds || currentSdk.noInterstitial) {
      dispatch("adStarted", sdkContext.lastRequestedAd);
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      // A start still waiting for the first interaction counts as started here,
      // so it doesn't fire during the ad and is restored afterwards
      let gameplayStarted =
        sdkContext.gameplayStarted || sdkContext.pendingGameplayStart;
      if (gameplayStarted) Wrapper.gameplayStop();
      dispatch("interstitial");
      listenOnce("interstitialEnd", (...args) => {
        if (gameplayStarted) Wrapper.gameplayStart();
        resolve(...args);
      });
    });
  },
  rewarded(size) {
    sdkContext.lastRequestedAd = "rewarded";
    if (!currentSdk || !currentSdk.hasAds || currentSdk.noRewarded) {
      dispatch("adStarted", sdkContext.lastRequestedAd);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      // A start still waiting for the first interaction counts as started here,
      // so it doesn't fire during the ad and is restored afterwards
      let gameplayStarted =
        sdkContext.gameplayStarted || sdkContext.pendingGameplayStart;
      if (gameplayStarted) Wrapper.gameplayStop();
      dispatch("rewarded", size);
      listenOnce("rewardedEnd", (...args) => {
        if (gameplayStarted) Wrapper.gameplayStart();
        resolve(...args);
      });
    });
  },
  onAdStarted(fn) {
    listen("adStarted", fn);
  },
  hasAds() {
    return currentSdk && currentSdk.hasAds ? 1 : 0;
  },
  hasInterstitialAds() {
    return currentSdk && currentSdk.hasAds && !currentSdk.noInterstitial
      ? 1
      : 0;
  },
  hasRewardedAds() {
    return currentSdk && currentSdk.hasAds && !currentSdk.noRewarded ? 1 : 0;
  },
  analyticsEvent({ category, what, action }) {
    dispatch("analyticsEvent", category, what, action);
  },
  movePill(topPercent, topPx) {
    dispatch("movePill", topPercent, topPx);
  },
  openExternalLink(url) {
    if (!currentSdk || !enabled) {
      window.open(url, "_blank");
      return;
    }
    dispatch("openExternalLink", url);
  },
  submitScore(name, score) {
    dispatch("submitScore", name, score);
  },
  login() {
    if (
      !currentSdk ||
      !currentSdk.hasAccounts ||
      !currentSdk.implementation.account
    ) {
      return Promise.reject(new Error("Accounts not supported"));
    }
    return currentSdk.implementation.account.login();
  },
  getUser() {
    if (
      !currentSdk ||
      !currentSdk.hasAccounts ||
      !currentSdk.implementation.account
    ) {
      return Promise.resolve(null);
    }
    return currentSdk.implementation.account.getUser();
  },
  getToken() {
    if (
      !currentSdk ||
      !currentSdk.hasToken ||
      !currentSdk.implementation.account
    ) {
      return Promise.resolve(null);
    }
    return currentSdk.implementation.account.getToken();
  },
  hasAccounts() {
    return currentSdk && currentSdk.hasAccounts ? 1 : 0;
  },
  hasToken() {
    return currentSdk && currentSdk.hasToken ? 1 : 0;
  },
  shareableURL(params) {
    if (!sdk || !sdk.shareableURL) return Promise.resolve("");
    let parsed = {};
    try {
      parsed = JSON.parse(params);
    } catch (e) {
      parsed = {};
    }
    return sdk.shareableURL(parsed);
  },
};

export default Wrapper;
