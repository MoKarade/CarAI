// src/services/navigation.ts — Navigation SPA légère par History API.

export function navigateTo(url: string): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname + window.location.search === url) return;
  window.history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
