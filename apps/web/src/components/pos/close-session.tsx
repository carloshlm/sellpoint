import { formatMoney, parseMoneyInput } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MoneyField } from "@/components/form/money-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useScopedCurrency } from "@/lib/admin/scope";
import { moneyInputError } from "@/lib/money";
import type { CashboxSession } from "@/lib/pos/api";
import { useCloseSession, useSessionTotals } from "@/lib/pos/hooks";
import { useAuthStore } from "@/stores/auth.store";
import { SessionBar } from "./session-bar";

/**
 * Un importe del arqueo que un API anterior puede no mandar. Lo que falta, o
 * lo que no es un número, vale cero: `formatMoney(NaN)` lanza y se llevaría la
 * pantalla entera.
 */
function importeOpcional(valor: string | undefined): number {
  const numero = Number(valor ?? 0);
  return Number.isFinite(numero) ? numero : 0;
}

/**
 * El cierre con arqueo.
 *
 * Muestra lo CALCULADO por método y pide lo CONTADO. La diferencia se ve en
 * vivo mientras se teclea — y **no bloquea el botón**: cuadrar la caja es
 * tarea humana, y bloquear un turno descuadrado obligaría al cajero a
 * "encontrar" el número que el sistema quiere, escribiendo el calculado en vez
 * de lo que contó. El descuadre escondido se repite; el visible se investiga.
 *
 * F10-MANFIX-10: el primer renglón es el FONDO INICIAL, lo que el cajón tenía
 * al abrir. Va siempre, también en $0.00: quien olvidó escribirlo al abrir ve
 * aquí por qué le sobra dinero. El esperado ya lo trae sumado del API.
 *
 * Los importes van en la moneda del negocio, como el campo de lo contado: un
 * negocio en euros no lee «$» en su propio arqueo.
 *
 * F10-CASHMOV-05: el esperado que manda el API es fondo + ventas en efectivo
 * + entradas − retiros − gastos del cajón, y cada parte tiene su renglón.
 */
export function CloseSession({
  session,
  onClosed,
}: {
  session: CashboxSession;
  /** El turno recién cerrado: la ruta baja su PDF y dice su folio. */
  onClosed?: (session: CashboxSession) => void;
}) {
  const { t } = useTranslation();
  const { data } = useSessionTotals(true);
  const cerrar = useCloseSession(onClosed);
  const currency = useScopedCurrency();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const [contado, setContado] = useState("");
  const [nota, setNota] = useState("");
  const [error, setError] = useState<string | null>(null);

  const dinero = (importe: number) => formatMoney(importe, currency, locale);
  const totales = data?.totals ?? [];
  // F9-EXP-10: se cuenta contra el efectivo ESPERADO (fondo + ventas − gastos
  // del cajón, y desde F10-CASHMOV + entradas − retiros), no contra las ventas
  // en efectivo: un gasto pagado del cajón no es un faltante del cajero, y el
  // fondo no es un sobrante.
  const gastos = data?.cashExpenses ?? { total: "0", count: 0, items: [] };
  // F10-CASHMOV-05: el efectivo que entró y salió sin una venta. Un API
  // anterior no los manda, y en cero no se pintan: la pantalla queda como hoy.
  const entradas = importeOpcional(data?.cashIn);
  const retiros = importeOpcional(data?.cashOut);
  // F10-TIPS-REG: las propinas del turno; sin ellas el bloque no se pinta.
  const propinas = data?.tips ?? [];
  const fondo = Number(data?.openingCash ?? session.openingCash);
  const esperado = Number(data?.expectedCash ?? 0);
  // Lo contado se valida como cualquier importe (Carlos, 2026-11-19): con
  // `Number("1,")` salía NaN, `formatMoney(NaN)` lanzaba y la pantalla entera
  // caía en «Something went wrong!». Mal escrito, no hay diferencia que
  // mostrar ni turno que cerrar: el campo dice cómo escribirlo.
  const errorContado = moneyInputError(contado);
  const declarado = errorContado === null ? parseMoneyInput(contado) : null;
  const diferencia = declarado === null ? null : declarado - esperado;

  return (
    <section className="flex max-w-md flex-col gap-4" data-testid="close-session">
      {/* Qué turno se está cerrando, con su almacén: cerrar el de otra
          sucursal por error es un descuadre que aparece al día siguiente. */}
      <SessionBar session={session} />
      <h1 className="font-semibold text-xl">{t("pos.session.closeTitle")}</h1>

      <div className="flex flex-col gap-1 rounded-md border border-input p-3 text-sm">
        <div className="flex justify-between text-muted-foreground">
          <span>{t("pos.session.openingCash")}</span>
          <span data-testid="opening-cash" className="font-medium">
            {dinero(fondo)}
          </span>
        </div>
        {totales.map((linea) => (
          <div key={linea.method} className="flex justify-between">
            <span>
              {t(`pos.payment.${linea.method}`)}{" "}
              <span className="text-muted-foreground text-xs">
                ({t("pos.session.saleCount", { count: linea.count })})
              </span>
            </span>
            <span data-testid={`total-${linea.method}`} className="font-medium">
              {dinero(Number(linea.total))}
            </span>
          </div>
        ))}
        {/* F10-CASHMOV-05: las entradas y los retiros, entre las ventas y los
            gastos, con el signo a la vista. Solo el que tiene algo: un
            renglón en cero confunde igual que el de los gastos. */}
        {entradas !== 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>{t("pos.session.cashIn")}</span>
            <span data-testid="total-cash-in" className="font-medium">
              +{dinero(entradas)}
            </span>
          </div>
        )}
        {retiros !== 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>{t("pos.session.cashOut")}</span>
            <span data-testid="total-cash-out" className="font-medium">
              −{dinero(retiros)}
            </span>
          </div>
        )}
        {/* Los gastos que salieron del cajón, con el signo a la vista, y el
            esperado contra el que se cuenta. Solo si hubo alguno: un turno sin
            gastos no necesita un renglón en cero que confunda. */}
        {gastos.count > 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>
              {t("pos.session.cashExpenses")}{" "}
              <span className="text-xs">
                ({t("pos.session.expenseCount", { count: gastos.count })})
              </span>
            </span>
            <span data-testid="total-cash-expenses" className="font-medium">
              −{dinero(Number(gastos.total))}
            </span>
          </div>
        )}
        {/* Cada gasto, con quién lo registró (Carlos, 2026-11-01): el
            Encargado puede cargarle uno al turno de otro cajero, y un total
            suelto no le dice al cajero cuál es ni quién lo puso. */}
        {gastos.items.length > 0 && (
          <ul
            aria-label={t("pos.session.cashExpenses")}
            className="flex flex-col gap-1 border-l-2 pl-3 text-muted-foreground text-xs"
          >
            {gastos.items.map((gasto) => (
              <li key={gasto.id} className="flex justify-between gap-3">
                <span className="min-w-0 break-words">
                  <span className="font-medium text-foreground">{gasto.folio}</span>
                  {/* F10-CASHREASON-07: la categoría, si el API la manda. Un
                      pago desde la caja sin nota se describe con el nombre de
                      su categoría: no se repite. */}
                  {gasto.category != null && (
                    <>
                      {" · "}
                      <span data-testid="cash-expense-category">{gasto.category.name}</span>
                    </>
                  )}
                  {gasto.description !== gasto.category?.name && (
                    <>
                      {" · "}
                      {gasto.description}
                    </>
                  )}
                  <span className="block">
                    {t("pos.session.expenseBy", { name: gasto.createdBy.name })}
                  </span>
                </span>
                <span className="shrink-0">−{dinero(Number(gasto.total))}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-between border-t pt-1">
          <span>{t("pos.session.expectedCash")}</span>
          <span data-testid="expected-cash" className="font-semibold">
            {dinero(esperado)}
          </span>
        </div>
      </div>

      {/* F10-TIPS-REG: las propinas no son venta ni cuentan en el efectivo
          esperado: se reparten aparte. Solo si el turno las tuvo. */}
      {propinas.length > 0 && (
        <div
          className="flex flex-col gap-1 rounded-md border border-input p-3 text-sm"
          data-testid="session-tips"
        >
          <h2 className="font-medium">{t("pos.session.tipsTitle")}</h2>
          {propinas.map((linea) => (
            <div key={linea.method} className="flex justify-between">
              <span>
                {t(`pos.payment.${linea.method}`)}{" "}
                <span className="text-muted-foreground text-xs">
                  ({t("pos.session.tipCount", { count: linea.count })})
                </span>
              </span>
              <span data-testid={`tips-${linea.method}`} className="font-medium">
                {dinero(Number(linea.amount))}
              </span>
            </div>
          ))}
          <p className="text-muted-foreground text-xs">{t("pos.session.tipsNote")}</p>
        </div>
      )}

      {/* Un importe como los demás (Carlos, 2026-09-08): la moneda a la vista
          y dos decimales al salir. La DIFERENCIA no espera al blur —se calcula
          mientras se teclea, que es lo que hace útil esta pantalla—, y un
          importe mal escrito avisa en vez de tumbarla (2026-11-19). */}
      <MoneyField
        label={t("pos.session.declaredCash")}
        value={contado}
        onChange={setContado}
        error={errorContado ? t(errorContado) : undefined}
      />

      {/* La diferencia se MUESTRA, nunca frena. Ver el docblock. */}
      {diferencia !== null && (
        <p data-testid="cash-difference" className="text-sm">
          {t("pos.session.difference")}:{" "}
          <span className={diferencia === 0 ? "font-medium" : "font-medium text-destructive"}>
            {dinero(diferencia)}
          </span>
        </p>
      )}

      <div className="flex flex-col gap-1">
        <Label htmlFor="closing-note">{t("pos.session.note")}</Label>
        <Input
          id="closing-note"
          value={nota}
          onChange={(event) => setNota(event.target.value)}
          placeholder={t("pos.session.notePlaceholder")}
        />
      </div>

      {error !== null && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}

      <Button
        disabled={declarado === null || cerrar.isPending}
        onClick={() => {
          setError(null);
          cerrar.mutate(
            { declaredCash: declarado ?? 0, ...(nota.trim() !== "" && { note: nota.trim() }) },
            { onError: (e) => setError(e.message || t("pos.session.closeFailed")) },
          );
        }}
      >
        {cerrar.isPending ? t("common.form.submitting") : t("pos.session.close")}
      </Button>
      <p className="text-muted-foreground text-xs">{t("pos.session.closeHint")}</p>
    </section>
  );
}
