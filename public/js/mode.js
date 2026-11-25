// Day and night switch in one frame. Fading every element's colors for a second kept the page repainting on a weak GPU.
export function applyMode(mode, env = globalThis) {
  const root = env.document.documentElement;
  const next = mode === 'night' ? 'night' : 'day';
  if (root.dataset.mode !== next) root.dataset.mode = next;
}
