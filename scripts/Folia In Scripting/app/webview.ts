/** WebViewController configuration and the one-off viewport reset after each load. */
import { bridgeScript } from "../shared/bridge"

export function createController(): WebViewController {
  const controller = new WebViewController({
    allowsInlineMediaPlayback: true,
    // false = honour the page's viewport limits (user-scalable=no / maximum-scale=1). With the
    // old `true` WKWebView ignored them, so pinch and double-tap could still zoom the whole app UI.
    ignoresViewportScaleLimits: false,
    mediaTypesRequiringUserActionForPlayback: "none",
    allowsPictureInPictureMediaPlayback: true,
    allowsAirPlayForMediaPlayback: true,
    // pageZoom is WebKit's own scale applied on top of the viewport. Pin it to the normal size.
    settings: { pageZoom: 1 },
  })
  controller.shouldAllowRequest = async (request: any) => /^(https?|about|data|blob):/i.test(request.url)
  return controller
}

/** The documentStart bridge fixes the viewport; this removes stale/duplicate viewport tags. */
export const VIEWPORT_RESET_SCRIPT = `
  (function () {
    var content = 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
    var metas = document.querySelectorAll('meta[name="viewport"]');
    // 删掉所有旧的，避免多条并存时 WebKit 只认第一条
    for (var i = 0; i < metas.length; i++) { metas[i].remove(); }
    var m = document.createElement('meta');
    m.name = 'viewport';
    m.content = content;
    document.head.appendChild(m);
    // 强制一次重排，让 WebKit 重新读 viewport
    void document.documentElement.offsetWidth;
    return m.content;
  })();
`

/** Registered once per controller: bridge, error handling and process-recovery listeners. */
export async function installControllerHooks(
  controller: WebViewController,
  handlers: {
    onFinish: (event: any) => void
    onFail: (event: any) => void
    onTerminated: () => void
    onState: (raw: any) => void
    onNativeCommand: (raw: any) => void
  },
): Promise<void> {
  await controller.addEventListener("loadFinish", handlers.onFinish)
  await controller.addEventListener("loadError", handlers.onFail)
  // WebKit kills the page process under memory pressure; bring the UI back automatically.
  await controller.addEventListener("webContentProcessTerminated", handlers.onTerminated)
  await controller.addScriptMessageHandler("foliaState", handlers.onState)
  await controller.addScriptMessageHandler("foliaNative", handlers.onNativeCommand)
  await controller.addUserScript({ source: bridgeScript(), injectionTime: "documentStart" })
}
