import { useEffect, useState } from "react";

const DESKTOP = "(min-width: 768px)";

/**
 * Si la pantalla es de computadora o tableta (el corte `md` de Tailwind), y
 * cambia sola al girar la tableta. En jsdom no hay `matchMedia`: cae a sí.
 */
export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia?.(DESKTOP)?.matches ?? true);

  useEffect(() => {
    const query = window.matchMedia?.(DESKTOP);
    if (query === undefined) return;
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  return isDesktop;
}
