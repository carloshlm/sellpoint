import { Link } from "@tanstack/react-router";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PriceCheckResult } from "@/components/offline/price-check-result";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSessionStore } from "@/lib/auth/session-bootstrap";
import { buildPriceIndex, searchPrices } from "@/lib/offline/price-search";
import { usePriceSnapshotState } from "@/lib/offline/price-snapshot";
import { snapshotAge } from "@/lib/offline/snapshot-age";
import { formatSnapshotDate } from "@/lib/offline/snapshot-date";
import type { StoredSnapshot } from "@/lib/offline/snapshot-store";
import { useOnline } from "@/lib/offline/use-online";
import { usePriceSnapshot } from "@/lib/offline/use-price-snapshot";
import { useFittingText } from "@/lib/ui/use-fitting-text";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

const MINUTE_MS = 60_000;

/**
 * F10-OFFLINE-03 — «Consulta de precios», la pantalla de cuando no hay red.
 *
 * Solo CONSULTA: no vende, no cotiza y no toca el carrito. Vender sin poder
 * revisar existencias sería regalar inventario (ver `OfflineBanner`).
 */
export function PriceCheckScreen() {
  const { t } = useTranslation();
  const snapshot = usePriceSnapshot();

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-semibold text-2xl">{t("offline.title")}</h1>
        <BackToRegister />
      </header>

      {snapshot === undefined && <p role="status">{t("common.form.loading")}</p>}
      {snapshot === null && (
        <div className="flex flex-col items-center gap-2 py-12 text-center">
          <p className="font-medium text-lg">{t("offline.empty.title")}</p>
          <p className="max-w-md text-muted-foreground text-sm">{t("offline.empty.body")}</p>
        </div>
      )}
      {snapshot && <SavedPrices snapshot={snapshot} />}
    </main>
  );
}

/**
 * Con sesión se navega sin recargar: el token vive en memoria y, sin red,
 * recargar lo perdería. Sin ella hay que recargar, que es lo que vuelve a
 * intentar la sesión.
 */
function BackToRegister() {
  const { t } = useTranslation();
  const hasSession = useAuthStore((s) => s.accessToken !== null && s.user !== null);
  return (
    <Button asChild variant="outline">
      {hasSession ? (
        <Link to="/pos">{t("offline.back")}</Link>
      ) : (
        <a href="/pos">{t("offline.back")}</a>
      )}
    </Button>
  );
}

function SavedPrices({ snapshot }: { snapshot: StoredSnapshot }) {
  const { t } = useTranslation();
  const age = snapshotAge(snapshot.syncedAt, useNow());
  const [text, setText] = useState("");
  // La búsqueda recorre todo el catálogo: que no le estorbe a la escritura.
  const query = useDeferredValue(text);
  const index = useMemo(() => buildPriceIndex(snapshot.products), [snapshot.products]);
  const { items, total } = useMemo(() => searchPrices(index, query), [index, query]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const hint = useFittingText<HTMLInputElement>(
    t("offline.searchPlaceholder"),
    t("offline.searchPlaceholderShort"),
  );
  // Estable a propósito: un ref nuevo en cada pintada soltaría el campo y lo
  // volvería a medir cada vez.
  const { ref: measureInput } = hint;
  const attachInput = useCallback(
    (input: HTMLInputElement | null) => {
      inputRef.current = input;
      measureInput(input);
    },
    [measureInput],
  );
  useEffect(() => inputRef.current?.focus(), []);

  return (
    <>
      <SnapshotStatus snapshot={snapshot} age={age} />

      <Input
        ref={attachInput}
        name="q"
        autoComplete="off"
        className="h-12 text-lg md:text-lg"
        aria-label={t("offline.search")}
        placeholder={hint.text}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          // Del DOM y no del estado, como en la caja: el lector escribe el
          // código y el Enter en el mismo suspiro.
          setText(e.currentTarget.value);
          // Seleccionado: el siguiente escaneo lo reemplaza en vez de pegarse.
          e.currentTarget.select();
        }}
      />

      {query.trim() === "" ? (
        <p className="text-muted-foreground text-sm">
          {t("offline.saved", { count: snapshot.products.length })}
        </p>
      ) : (
        total === 0 &&
        query.trim().length > 1 && (
          <p className="break-words text-muted-foreground">
            {t("offline.noResults", { query: query.trim() })}
          </p>
        )
      )}

      <ul className="flex flex-col gap-3">
        {items.map((result) => (
          <PriceCheckResult
            key={result.product.id}
            result={result}
            currency={snapshot.currency}
            showPrices={age !== "expired"}
          />
        ))}
      </ul>

      {total > items.length && (
        <p className="text-muted-foreground text-sm">
          {t("offline.more", { shown: items.length, total })}
        </p>
      )}
    </>
  );
}

/** De cuándo son los precios. Se queda a la vista al recorrer los resultados. */
function SnapshotStatus({
  snapshot,
  age,
}: {
  snapshot: StoredSnapshot;
  age: ReturnType<typeof snapshotAge>;
}) {
  const { t, i18n } = useTranslation();
  const online = useOnline();
  const reachable = usePriceSnapshotState((s) => s.reachable);
  const sessionUnavailable = useSessionStore((s) => s.status === "unavailable");
  const offline = !online || !reachable || sessionUnavailable;
  const date = formatSnapshotDate(snapshot.syncedAt, i18n.language, snapshot.timezone);

  return (
    <div
      role="status"
      data-testid="price-check-status"
      className={cn(
        "sticky top-0 z-10 rounded-md px-3 py-2 text-sm",
        age === "fresh" ? "bg-muted" : "bg-destructive font-medium text-destructive-foreground",
      )}
    >
      <p>{t(offline ? "offline.status.offline" : "offline.status.online", { date })}</p>
      {age !== "fresh" && <p>{t(`offline.status.${age}`)}</p>}
      {snapshot.taxMode === "excluded" && age !== "expired" && <p>{t("offline.taxIncluded")}</p>}
    </div>
  );
}

/** La hora, al minuto: una pantalla que se queda abierta también envejece. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
