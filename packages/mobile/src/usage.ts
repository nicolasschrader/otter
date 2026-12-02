import {
  anonymousEvent,
  type UsageApp,
  type UsageEvent,
  type UsageProperties,
  type UsageTransport,
} from "@otter/client/usage";
import Constants from "expo-constants";
import type { PostHog } from "posthog-react-native";

/**
 * PostHog in a release build with a project key (docs/analytics.md: app.config.ts's `extra`);
 * the console in development, which never sends; nothing in a release over made-up data.
 */
export function phoneUsage(
  app: UsageApp["app"],
  made?: { fake: boolean },
): UsageTransport | undefined {
  const about: UsageApp = {
    app,
    platform: "ios",
    version: Constants.expoConfig?.version ?? "0.0.0",
    channel: __DEV__ ? "development" : "stable",
  };
  if (__DEV__)
    return {
      app: about,
      send: (_id, event, properties) => console.info("[usage]", event, properties),
      stop: () => console.info("[usage] stopped"),
    };
  const extra = Constants.expoConfig?.extra as
    | { posthogKey?: string; posthogHost?: string }
    | undefined;
  if (made?.fake || !extra?.posthogKey) return undefined;
  return posthogTransport(about, extra.posthogKey, extra.posthogHost ?? "https://eu.i.posthog.com");
}

function posthogTransport(app: UsageApp, key: string, host: string): UsageTransport {
  let installId = "";
  let client: Promise<PostHog> | null = null;
  // Loaded at the first event, after the user said yes: nothing of PostHog's runs before. One
  // client per install: core sends the SDK's own distinct id, which `bootstrap` makes the install's.
  const load = (id: string) =>
    import("posthog-react-native").then(({ default: Client }) => {
      // Only the batched events go out. The SDK (4.87) fetches its remote config at startup
      // whatever `disableRemoteConfig` says, so anything else is answered here, empty.
      class Anonymous extends Client {
        override fetch(...[url, options]: Parameters<PostHog["fetch"]>) {
          return url.endsWith("/batch/")
            ? super.fetch(url, options)
            : Promise.resolve({ status: 200, text: async () => "{}", json: async () => ({}) });
        }
      }
      return new Anonymous(key, {
        host,
        bootstrap: { distinctId: id },
        personProfiles: "never",
        persistence: "memory",
        // The app and device properties it adds (the device's name among them) aren't wanted.
        customAppProperties: () => ({}),
        setDefaultPersonProperties: false,
        captureAppLifecycleEvents: false,
        enableSessionReplay: false,
        disableSurveys: true,
        disableRemoteConfig: true,
        preloadFeatureFlags: false,
        errorTracking: {
          autocapture: { uncaughtExceptions: false, unhandledRejections: false, console: false },
        },
        disableGeoip: true,
        flushAt: 20,
        flushInterval: 30_000,
        before_send: (event) => event && anonymousEvent(event, installId),
      });
    });
  return {
    app,
    send(id: string, event: UsageEvent, properties: UsageProperties) {
      if (client && id !== installId) void client.then((posthog) => posthog.optOut());
      if (id !== installId) client = load(id);
      installId = id;
      void client?.then((posthog) => posthog.capture(event, properties));
    },
    stop() {
      // What's captured from now is dropped (before_send without an install), and nothing more queued.
      installId = "";
      void client?.then((posthog) => posthog.optOut());
      client = null;
    },
  };
}
