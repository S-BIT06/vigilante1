export type Theme = 'dark' | 'light';

const KEY = 'vigilante_theme';

/** The look is set on the page before the first paint (index.html), and lives there. */
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** Switches the look. The new one opens as a circle from the given point, where the browser can do that. */
export function toggleTheme({ x, y }: { x: number; y: number }): void {
  const root = document.documentElement;
  const flip = () => {
    root.dataset.theme = currentTheme() === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(KEY, root.dataset.theme);
    } catch {
      // Private windows may refuse storage: the look then lasts until the page is closed.
    }
  };
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    flip();
    return;
  }
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  document
    .startViewTransition(flip)
    .ready.then(() => {
      root.animate(
        { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 700, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' },
      );
    })
    .catch(() => undefined);
}
