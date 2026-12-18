import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { OnboardingGate } from "@/components/auth/onboarding-gate";
import { PermissionGate } from "@/components/auth/permission-gate";
import { ProtectedRoute } from "@/components/auth/protected-route";
import { FeatureGate } from "@/components/billing/feature-gate";
import { AppLayout } from "@/components/layout/app-layout";
import { PrintTicketButton } from "@/components/pos/print-ticket-button";
import { QuoteBuilder } from "@/components/pos/quote-builder";

/**
 * F4-QUOTE-03 — armar una cotización.
 *
 * **Sin `useSession`, a propósito.** Es la única pantalla del POS que no
 * pregunta por el turno: cotizar no exige caja. Copiar acá el guardia de
 * `/pos` sería pedir que abran una caja para contestar "¿cuánto me sale?".
 */
function NewQuoteContent() {
  const { t } = useTranslation();
  const [generada, setGenerada] = useState<{ id: string; folio: string } | null>(null);
  const avisoRef = useRef<HTMLDivElement>(null);

  // Visto al grabar el tutorial (2026-12-16): con el teclado en pantalla
  // abierto, el aviso con el folio salía arriba, fuera de la vista. En una
  // tableta tocar «Generar cotización» no le quita el foco a la nota, así que
  // el campo lo suelta aquí (el teclado se cierra) y el aviso entra a la
  // vista. `scrollIntoView` va con `?.`: jsdom no lo implementa.
  useEffect(() => {
    if (generada === null) {
      return;
    }
    const enfocado = document.activeElement;
    if (enfocado instanceof HTMLInputElement || enfocado instanceof HTMLTextAreaElement) {
      enfocado.blur();
    }
    avisoRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [generada]);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-semibold text-xl">{t("pos.quote.newTitle")}</h1>

      {generada !== null && (
        <div
          ref={avisoRef}
          className="flex flex-wrap items-center gap-3 rounded-md bg-primary/10 px-3 py-2"
          data-testid="quote-done"
        >
          <p role="status" className="font-medium text-sm">
            {t("pos.quote.done", { folio: generada.folio })}
          </p>
          {/* El papel con el que el cliente vuelve. Lleva la marca COTIZACIÓN y
              la leyenda de que el precio final se calcula en caja. Sale SOLO
              al generarla, como el ticket de la venta (Carlos, 2026-09-04):
              el cliente está enfrente esperándolo. `key` por cotización —cada
              una es un papel nuevo— y el botón queda para repetirlo. */}
          <PrintTicketButton
            key={generada.id}
            kind="quote"
            id={generada.id}
            folio={generada.folio}
            autoPrint
          />
        </div>
      )}

      <QuoteBuilder onDone={setGenerada} />
    </div>
  );
}

function NewQuoteRoute() {
  return (
    <ProtectedRoute>
      <OnboardingGate>
        <AppLayout>
          <FeatureGate feature="quotes">
            <PermissionGate need="pos:quote">
              <NewQuoteContent />
            </PermissionGate>
          </FeatureGate>
        </AppLayout>
      </OnboardingGate>
    </ProtectedRoute>
  );
}

export const Route = createFileRoute("/pos/quotes/new")({ component: NewQuoteRoute });
