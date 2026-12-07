export const MODAL_ROUTES = new Set(["search", "compose", "settings"]);

export type StackRouteLike = { name: string };

export function planThreadNavigation(routes: readonly StackRouteLike[] | null | undefined): {
  popCount: number;
  method: "replace" | "navigate";
} {
  if (!routes || routes.length === 0) return { popCount: 0, method: "navigate" };
  let popCount = 0;
  for (let i = routes.length - 1; i > 0 && MODAL_ROUTES.has(routes[i]!.name); i -= 1) {
    popCount += 1;
  }
  const top = routes[routes.length - 1 - popCount]?.name;
  return {
    popCount,
    method: top === "thread" || top === "open" ? "replace" : "navigate",
  };
}

export function planInboxNavigation(routes: readonly StackRouteLike[] | null | undefined): {
  popCount: number;
} {
  if (!routes || routes.length <= 1) return { popCount: 0 };
  const indexPos = routes.findIndex((route) => route.name === "index");
  if (indexPos < 0) return { popCount: 0 };
  return { popCount: routes.length - 1 - indexPos };
}
