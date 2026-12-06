// The nav's account link: "Sign in" until this browser is signed in to Otter, then the
// account page (or, on an app's pages, the app). Local development never asks production.
(() => {
  const link = document.querySelector(".nav .account");
  if (!link || location.hostname !== "otterware.app") return;
  fetch("https://accounts.otterware.app/otter/session", { credentials: "include" })
    .then((response) => (response.ok ? response.json() : null))
    .then((session) => {
      if (!session?.signedIn) return;
      link.textContent = link.dataset.signedIn;
      if (link.dataset.signedInHref) link.href = link.dataset.signedInHref;
    })
    .catch(() => {});
})();

// Visits, counted anonymously by PostHog (Otter's project, EU): no cookies or storage, no
// person profiles, no autocapture or replay; page views only. Only on otterware.app.
(() => {
  if (location.hostname !== "otterware.app") return;
  const script = document.createElement("script");
  script.src = "https://eu-assets.i.posthog.com/static/array.js";
  script.async = true;
  script.addEventListener("load", () =>
    window.posthog?.init("phc_xLiXUTyfhVH7FT4jfDMASgpHqoTGzk4PHFfYEGtA9qAQ", {
      api_host: "https://eu.i.posthog.com",
      cookieless_mode: "always",
      person_profiles: "never",
      autocapture: false,
      capture_pageview: true,
      capture_pageleave: true,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      capture_performance: false,
      rageclick: false,
      disable_session_recording: true,
      disable_surveys: true,
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
    }),
  );
  document.head.append(script);
})();
