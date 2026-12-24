import { fullName } from "@sellpoint/shared";
import { Eye } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { closeViewAs } from "@/lib/auth/view-as";
import { keepLinksInView } from "@/lib/auth/view-as-links";
import { useAuthStore } from "@/stores/auth.store";

/**
 * La franja de «Ver como» (2026-12-20). Se queda arriba al bajar por la página:
 * la vista es idéntica a la aplicación de verdad, y lo único que la distingue
 * de la cuenta propia es este aviso.
 *
 * También es el reloj: a la hora de vencer termina la vista aunque nadie toque
 * nada, para que los datos de un cliente no se queden en la pantalla. El
 * candado de verdad es el del servidor, que deja de aceptar el token.
 */
export function ViewAsBanner() {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const expiresAt = user?.viewAs?.expiresAt;

  useEffect(() => {
    if (!expiresAt) return;
    const end = new Date(expiresAt).getTime();
    // Mira la hora cada segundo en vez de esperar media hora de corrido: un
    // temporizador largo se detiene con la computadora suspendida.
    const timer = setInterval(() => {
      if (Date.now() >= end) {
        closeViewAs();
      }
    }, 1_000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  useEffect(() => (expiresAt ? keepLinksInView() : undefined), [expiresAt]);

  // El aviso se queda arriba al desplazar la página, y el menú lateral también:
  // le dice cuánto mide para que empiece debajo de él (`side-menu.tsx`).
  const bannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const banner = bannerRef.current;
    if (!expiresAt || !banner) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty("--view-as-height", `${banner.offsetHeight}px`),
    );
    observer.observe(banner);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--view-as-height");
    };
  }, [expiresAt]);

  if (!user || !expiresAt) {
    return null;
  }

  const time = new Intl.DateTimeFormat(i18n.language, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(expiresAt));

  return (
    <div
      ref={bannerRef}
      role="status"
      data-testid="view-as-banner"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-foreground px-3 py-1.5 text-center text-background text-sm"
    >
      <Eye className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />
      <span className="min-w-0">
        {t("common.viewAs.banner", { name: fullName(user), business: user.tenant.name, time })}
      </span>
      <button
        type="button"
        onClick={closeViewAs}
        className="rounded-sm font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-background"
      >
        {t("common.viewAs.exit")}
      </button>
    </div>
  );
}
