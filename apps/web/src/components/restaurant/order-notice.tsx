import { createContext, useContext, useMemo, useState } from "react";

/**
 * El aviso verde de la cuenta de una mesa es UNO: el de lo último que salió
 * bien (QA del restaurante, 2026-11-28). Cada aviso vivía en su componente y
 * nadie lo quitaba: «Agregamos 1 renglón a la cuenta.» seguía a la vista
 * después de corregir y de anular, y tras «Rehacer» el aviso todavía nombraba
 * el folio de la cuenta ya cancelada.
 *
 * Cada acción que sale bien REEMPLAZA el aviso con el suyo (`show`) o, si no
 * tiene, lo quita (`clear`): corregir, anular, rehacer, cancelar. Cada aviso
 * se sigue pintando donde se hizo la acción —el de la ronda en «Pedir», el de
 * la mesa junto a «Cambiar de mesa», y ahí mismo los de unir y separar una
 * mesa—, pero nunca hay dos a la vez.
 */
export type OrderNotice =
  | { kind: "round"; count: number }
  | { kind: "moved"; table: string }
  /** F9-RESTO-36: `folio` es el de la cuenta que se sumó, si la mesa estaba ocupada. */
  | { kind: "joined"; table: string; folio: string | null }
  | { kind: "separated"; table: string }
  | { kind: "ready"; folios: string[] };

interface OrderNoticeValue {
  notice: OrderNotice | null;
  /** Lo que acaba de salir bien: reemplaza el aviso que hubiera. */
  show: (notice: OrderNotice) => void;
  /**
   * Una acción salió bien sin aviso propio: el anterior ya no dice la verdad.
   * Con `kind`, solo se quita si es de ese tipo: empezar otra ronda quita el
   * «Agregamos…» y nada más, como antes.
   */
  clear: (kind?: OrderNotice["kind"]) => void;
}

const OrderNoticeContext = createContext<OrderNoticeValue | null>(null);

export function OrderNoticeProvider({ children }: { children: React.ReactNode }) {
  const [notice, setNotice] = useState<OrderNotice | null>(null);
  const value = useMemo<OrderNoticeValue>(
    () => ({
      notice,
      show: setNotice,
      clear: (kind) =>
        setNotice((actual) => (kind === undefined || actual?.kind === kind ? null : actual)),
    }),
    [notice],
  );
  return <OrderNoticeContext.Provider value={value}>{children}</OrderNoticeContext.Provider>;
}

export function useOrderNotice(): OrderNoticeValue {
  const value = useContext(OrderNoticeContext);
  if (value === null) {
    throw new Error("useOrderNotice() va dentro de <OrderNoticeProvider>");
  }
  return value;
}
