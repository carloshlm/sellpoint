import { type Currency, formatMoney, isDiscountCode, parseMoneyInput } from "@sellpoint/shared";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { MoneyField } from "@/components/form/money-field";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { RowAction } from "@/components/ui/row-action";
import { SuccessNotice } from "@/components/ui/success-notice";
import { usePlan } from "@/lib/billing/use-plan";
import type {
  CashboxCategories,
  CashboxCategory,
  CashboxPayment,
} from "@/lib/expenses/cashbox-api";
import {
  useCancelCashboxPayment,
  useCashboxCategories,
  useCreateCashboxEntry,
  useCreateCashboxPayment,
  useCreateCashboxWithdrawal,
} from "@/lib/expenses/cashbox-hooks";
import { formatBusinessTime } from "@/lib/inventory/format-date";
import { moneyInputError } from "@/lib/money";
import type { CashMovement, CashMovementReason, CashMovementType } from "@/lib/pos/api";
import { useCancelCashMovement, useCashMovements, useCreateCashMovement } from "@/lib/pos/hooks";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

/**
 * Los motivos de cada tipo, en el orden en que se ofrecen. Son los que acepta
 * la base (CHECK de `cash_movements`): «Fondo para cambio» solo entra y el
 * banco solo saca; la caja fuerte y el dueño van con los dos, cada uno con su
 * nombre (F10-CASHREASON-09: el efectivo que vuelve de la caja fuerte o que
 * pone el dueño es el espejo de un traslado, no un motivo del negocio); «Otro»
 * va con los dos y pide nota. La etiqueta es por tipo:
 * `pos.cashMovement.reasons.<tipo>.<motivo>`.
 *
 * Viven aquí y no en `lib/pos/api.ts` porque son lo que la PANTALLA ofrece, y
 * porque las pruebas de las rutas reemplazan ese módulo entero con su mock.
 *
 * F10-CASHCAT — es la lista de la caja SIN el módulo de Gastos. Con él, estos
 * mismos motivos viven en el catálogo (sembrados en todo negocio, con el mismo
 * nombre) y el dueño decide cuáles ve el cajero. La etiqueta de aquí sigue
 * nombrando un movimiento sin categoría en la lista del turno.
 */
const REASONS: Record<CashMovementType, readonly CashMovementReason[]> = {
  in: ["change_fund", "safe", "owner", "other"],
  out: ["safe", "bank_deposit", "owner", "other"],
};

const TYPES: readonly CashMovementType[] = ["in", "out"];

/** El largo de la nota y del motivo de anulación (VARCHAR(300)): el API rechaza más. */
const NOTE_MAX = 300;

/** El motivo de una anulación, como el de una venta: decirlo antes del clic. */
const CANCEL_REASON_MIN = 3;

/** ¿El negocio tiene código de autorización? Lo define el administrador en Mi perfil. */
const useCodigoConfigurado = () => useAuthStore((s) => s.user?.tenant.discountCodeSetAt != null);

/**
 * F10-CASHREASON-08 y F10-CASHCAT — lo que se elige en «Motivo». Sin el módulo
 * de Gastos, un motivo fijo de `REASONS`. Con él, solo el catálogo del negocio
 * (lo activo y marcado «Desde la caja»): un TRASLADO (una categoría de retiro),
 * un PAGO (una de gasto) o una ENTRADA (una de entrada). En el `<select>`
 * viajan como `reason:safe`, `withdrawal:<id>`, `payment:<id>` y `entry:<id>`.
 */
type Choice =
  | { kind: "reason"; reason: CashMovementReason }
  | { kind: "withdrawal"; category: CashboxCategory }
  | { kind: "payment"; category: CashboxCategory }
  | { kind: "entry"; category: CashboxCategory };

/**
 * F10-CASHCAT-09 — la línea debajo de «Motivo»: qué es lo elegido y qué le
 * pasa a la utilidad, en palabras de caja (Carlos, 2026-11-30: «Que me
 * recomiendas para que sea entendible para los que registran esto?»). Un gasto
 * la baja; un traslado no la cambia, salvo que su categoría tenga «Afecta la
 * utilidad». La lista fija (sin el módulo de Gastos) no lleva leyenda: sin el
 * módulo no hay utilidad neta que explicar.
 */
function leyendaDelMotivo(elegido: Choice | null, t: (key: string) => string): string | undefined {
  if (elegido === null || elegido.kind === "reason") {
    return undefined;
  }
  if (elegido.kind === "payment") {
    return t("pos.cashMovement.paymentHint");
  }
  const cuenta = elegido.category.affectsProfit === true;
  if (elegido.kind === "withdrawal") {
    return t(cuenta ? "pos.cashMovement.withdrawalProfitHint" : "pos.cashMovement.withdrawalHint");
  }
  return t(cuenta ? "pos.cashMovement.entryProfitHint" : "pos.cashMovement.entryHint");
}

const choiceValue = (choice: Choice) =>
  choice.kind === "reason" ? `reason:${choice.reason}` : `${choice.kind}:${choice.category.id}`;

/**
 * Las opciones del tipo, en el orden en que se ven. `null` es la caja sin el
 * módulo de Gastos: la lista fija de siempre. Con el catálogo, un retiro
 * ofrece primero los traslados y luego los pagos; una entrada, las de entrada.
 * Un API anterior a F10-CASHCAT no manda `withdrawals`: no hay traslados.
 */
function choicesOf(tipo: CashMovementType, catalogo: CashboxCategories | null): Choice[] {
  if (catalogo === null) {
    return REASONS[tipo].map((reason) => ({ kind: "reason", reason }));
  }
  if (tipo === "in") {
    return catalogo.entries.map((category) => ({ kind: "entry", category }));
  }
  return [
    ...(catalogo.withdrawals ?? []).map((category) => ({ kind: "withdrawal" as const, category })),
    ...catalogo.payments.map((category) => ({ kind: "payment" as const, category })),
  ];
}

/**
 * Lo que dice el `<select>`, contra las opciones de HOY. Una categoría que ya
 * no está (el dueño la desmarcó y la lista se refrescó), o un valor del otro
 * tipo, cae a la primera opción: nunca se manda algo que no se ve. Sin
 * opciones, no hay nada que elegir.
 */
function choiceOf(value: string, opciones: readonly Choice[]): Choice | null {
  return opciones.find((opcion) => choiceValue(opcion) === value) ?? opciones[0] ?? null;
}

/**
 * F10-CASHMOV-04 — «Efectivo»: las entradas y los retiros del turno.
 *
 * Hasta ahora del cajón solo salían gastos, así que el efectivo que el cajero
 * se lleva a la caja fuerte aparecía como FALTANTE al cerrar. Aquí se registra
 * en el momento, sin salir de la venta, y abajo se ven los movimientos del
 * turno con «Anular».
 *
 * Un movimiento no es un gasto: no toca la utilidad ni el reporte de Gastos.
 * Lo registra quien tiene el turno abierto, en su propio turno. El retiro, y
 * la anulación de una entrada, piden el código del negocio si existe: las dos
 * cosas bajan el efectivo esperado. Las reglas las cuida el API; la pantalla
 * solo evita mandar lo que ya sabe que va a rebotar y dice con sus palabras
 * lo que el API rechaza.
 *
 * F10-CASHREASON-08 y F10-CASHCAT — con el módulo de Gastos, el motivo es SOLO
 * el catálogo del negocio: lo activo y marcado «Desde la caja» en GASTOS ›
 * Categorías (Carlos, 2026-11-29). En un retiro, «Categorías de retiro» (las
 * de retiro: el dinero cambia de lugar y sigue siendo del negocio) y «Tus
 * gastos» (las de gasto): un pago SÍ es un gasto, pagado del cajón, y pide el
 * código igual que un retiro. En una entrada, «Categorías de entrada» (Carlos,
 * 2026-11-30: los grupos con esos nombres, «para que se vea uniforme el
 * diseño»). Un traslado y una entrada siguen siendo movimientos, que no tocan
 * la utilidad. Si el tipo no tiene ninguno, el diálogo lo dice y no deja
 * registrar. Sin el módulo, el diálogo es el de siempre, con la lista fija y
 * sin grupos.
 *
 * Se monta solo cuando está abierto: los movimientos se piden al abrir, no
 * en cada carga de la pantalla de venta.
 */
export function CashMovementDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("pos.cashMovement.title")}
      // Un formulario: un clic fuera o un Escape perderían lo tecleado (F10-RESTO-CUENTAS).
      closeOnOutside={false}
    >
      <div className="flex flex-col gap-6">
        <p className="text-muted-foreground text-sm">{t("pos.cashMovement.intro")}</p>
        <CashMovementForm onClose={onClose} />
        <MovementList />
      </div>
    </Dialog>
  );
}

function CashMovementForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const codigoConfigurado = useCodigoConfigurado();
  const registrar = useCreateCashMovement();
  const pagar = useCreateCashboxPayment();
  const entrar = useCreateCashboxEntry();
  const trasladar = useCreateCashboxWithdrawal();

  // Sin el módulo de Gastos no se pregunta: el API respondería 402 y el
  // diálogo tiene que quedar como antes (molde: `alerts-block.tsx`).
  const conGastos = usePlan().hasModule("expenses");
  const { data: catalogo, isError: catalogoFallo } = useCashboxCategories(conGastos);

  // El retiro va de entrada: es lo que el cajero viene a registrar casi
  // siempre (el efectivo que se lleva a la caja fuerte). El motivo arranca en
  // el primero de la lista: «A la caja fuerte».
  const [tipo, setTipo] = useState<CashMovementType>("out");
  const [valor, setValor] = useState("");
  const [importe, setImporte] = useState("");
  const [nota, setNota] = useState("");
  const [codigo, setCodigo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [registrado, setRegistrado] = useState<"in" | "out" | "payment" | null>(null);
  // La llave contra el doble pago nace al abrir el diálogo. Se renueva tras
  // una respuesta del API: el siguiente pago es OTRO pago, y con la misma
  // llave el API devolvería el anterior. Sin respuesta (se cayó la red) se
  // conserva: el reintento es el mismo pago.
  const [llave, setLlave] = useState(() => crypto.randomUUID());

  // Un aviso como «hay $768.50» deja de ser cierto en cuanto cambian los
  // movimientos (por ejemplo, al anular uno desde la lista): se borra para no
  // enseñar la cifra vieja del cajón. Se ajusta al pintar, no en un efecto.
  const { data: movimientos } = useCashMovements();
  const [movimientosVistos, setMovimientosVistos] = useState(movimientos);
  if (movimientos !== movimientosVistos) {
    setMovimientosVistos(movimientos);
    setError(null);
  }

  // Con el módulo, mientras el catálogo no llega (o si no llegó) no hay
  // opciones: la lista fija ya no es lo que el cajero puede usar.
  const opciones = conGastos ? (catalogo ? choicesOf(tipo, catalogo) : []) : choicesOf(tipo, null);
  const elegido = choiceOf(valor, opciones);
  const sinMotivos = conGastos && catalogo !== undefined && opciones.length === 0;
  const sinCatalogo = conGastos && catalogo === undefined && catalogoFallo;

  const cambiarTipo = (nuevo: CashMovementType) => {
    setTipo(nuevo);
    // Solo el «Otro» fijo se queda, con su nota: significa lo mismo en los dos
    // tipos. Lo demás cambia al primero de la lista: una categoría es de un
    // solo tipo, y la caja fuerte o el dueño (F10-CASHREASON-09) existen en
    // los dos pero dicen lo CONTRARIO («A la caja fuerte» y «De la caja
    // fuerte»).
    if (elegido?.kind !== "reason" || elegido.reason !== "other") {
      setValor("");
    }
    setError(null);
  };

  // Un importe como los demás de la app: mal escrito avisa; en cero o
  // negativo no es un movimiento.
  const errorFormato = moneyInputError(importe);
  const monto = errorFormato === null ? parseMoneyInput(importe) : null;
  const importeValido = monto !== null && monto > 0;
  const errorImporte =
    errorFormato !== null
      ? t(errorFormato)
      : monto !== null && monto <= 0
        ? t("pos.cashMovement.amountPositive")
        : undefined;

  const notaLimpia = nota.trim();
  // Una categoría ya dice de qué se trata: solo «Otro» exige la nota, el fijo
  // o el del catálogo (`needsNote`, aunque el dueño le haya cambiado el nombre).
  const pideNota =
    elegido === null
      ? false
      : elegido.kind === "reason"
        ? elegido.reason === "other"
        : elegido.category.needsNote;
  const faltaNota = pideNota && notaLimpia === "";
  const ayudaNota = !pideNota
    ? undefined
    : elegido?.kind === "reason"
      ? t("pos.cashMovement.noteRequired")
      : t("pos.cashMovement.noteRequiredFor", { name: elegido?.category.name ?? "" });

  // El código: solo en lo que saca dinero (un retiro o un pago) y solo si el
  // negocio lo tiene. Es el mismo del descuento, con su misma etiqueta, ayuda
  // y validación.
  const pideCodigo = tipo === "out" && codigoConfigurado;
  const codigoValido = !pideCodigo || isDiscountCode(codigo);
  const errorCodigo =
    pideCodigo && importeValido && !codigoValido ? t("pos.discount.codeInvalid") : undefined;

  const enviando =
    registrar.isPending || pagar.isPending || entrar.isPending || trasladar.isPending;
  const bloquea = elegido === null || !importeValido || faltaNota || !codigoValido || enviando;

  const enviar = (event: FormEvent) => {
    event.preventDefault();
    if (bloquea || monto === null || elegido === null) {
      return;
    }
    setError(null);
    setRegistrado(null);
    const conNota = notaLimpia !== "" && { note: notaLimpia };
    // Lo que no se pidió no viaja: una entrada nunca manda código.
    const conCodigo = pideCodigo && { code: codigo };
    const listo = (que: "in" | "out" | "payment") => () => {
      setImporte("");
      setNota("");
      setCodigo("");
      setRegistrado(que);
    };
    const fallo = (e: { statusCode: number; message: string }) =>
      setError(e.message || t("pos.cashMovement.failed"));

    switch (elegido.kind) {
      case "payment":
        pagar.mutate(
          {
            input: { categoryId: elegido.category.id, amount: monto, ...conNota, ...conCodigo },
            idempotencyKey: llave,
          },
          {
            onSuccess: () => {
              setLlave(crypto.randomUUID());
              listo("payment")();
            },
            onError: (e) => {
              if (e.statusCode !== 0) setLlave(crypto.randomUUID());
              fallo(e);
            },
          },
        );
        return;
      case "withdrawal":
        trasladar.mutate(
          { categoryId: elegido.category.id, amount: monto, ...conNota, ...conCodigo },
          { onSuccess: listo("out"), onError: fallo },
        );
        return;
      case "entry":
        entrar.mutate(
          { categoryId: elegido.category.id, amount: monto, ...conNota },
          { onSuccess: listo("in"), onError: fallo },
        );
        return;
      case "reason":
        registrar.mutate(
          { type: tipo, reason: elegido.reason, amount: monto, ...conNota, ...conCodigo },
          { onSuccess: listo(tipo), onError: fallo },
        );
        return;
    }
  };

  // Con el catálogo, todo va en grupos: un retiro, «Categorías de retiro» y
  // «Tus gastos»; una entrada, «Categorías de entrada». Un grupo vacío no se
  // pinta. Sin el módulo, la lista fija va suelta, como siempre.
  const opcion = (choice: Choice) => ({
    value: choiceValue(choice),
    label:
      choice.kind === "reason"
        ? t(`pos.cashMovement.reasons.${tipo}.${choice.reason}`)
        : choice.category.name,
  });
  const deClase = (kind: Choice["kind"]) =>
    opciones.filter((choice) => choice.kind === kind).map(opcion);
  const pagos = deClase("payment");
  const grupos = !conGastos
    ? []
    : (tipo === "out"
        ? [
            { label: t("pos.cashMovement.groupWithdrawals"), options: deClase("withdrawal") },
            { label: t("pos.cashMovement.groupExpenses"), options: pagos },
          ]
        : [{ label: t("pos.cashMovement.groupEntries"), options: deClase("entry") }]
      ).filter((grupo) => grupo.options.length > 0);
  const sueltos = conGastos ? [] : opciones.map(opcion);

  const textoBoton =
    elegido?.kind === "payment"
      ? "pos.cashMovement.submitPayment"
      : tipo === "in"
        ? "pos.cashMovement.submitIn"
        : "pos.cashMovement.submitOut";
  const textoRegistrado = {
    in: "pos.cashMovement.createdIn",
    out: "pos.cashMovement.createdOut",
    payment: "pos.cashMovement.createdPayment",
  } as const;

  return (
    <form onSubmit={enviar} noValidate className="flex flex-col gap-4">
      {error !== null && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {error}
        </p>
      )}
      {registrado !== null && (
        <SuccessNotice testId="cash-movement-created">
          {t(textoRegistrado[registrado])}
        </SuccessNotice>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium text-sm">{t("pos.cashMovement.typeLabel")}</legend>
        <div className="flex gap-2">
          {TYPES.map((opcion) => (
            <Button
              key={opcion}
              type="button"
              variant={opcion === tipo ? "default" : "outline"}
              aria-pressed={opcion === tipo}
              className="flex-1"
              onClick={() => cambiarTipo(opcion)}
            >
              {t(`pos.cashMovement.type.${opcion}`)}
            </Button>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <MoneyField
          label={t("pos.cashMovement.amount")}
          value={importe}
          onChange={(nuevo) => {
            setImporte(nuevo);
            setRegistrado(null);
          }}
          error={errorImporte}
        />
        <SelectField
          label={t("pos.cashMovement.reason")}
          value={elegido === null ? "" : choiceValue(elegido)}
          onChange={(event) => setValor(event.target.value)}
          options={sueltos}
          groups={grupos}
          disabled={opciones.length === 0}
          hint={leyendaDelMotivo(elegido, t)}
        />
      </div>

      {sinMotivos && (
        <p
          data-testid="cash-movement-no-reasons"
          className="rounded-md bg-warning-soft px-3 py-2 text-sm"
        >
          {t("pos.cashMovement.noReasons")}
        </p>
      )}
      {sinCatalogo && (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm">
          {t("pos.cashMovement.reasonsLoadFailed")}
        </p>
      )}

      <TextField
        label={t(pideNota ? "pos.cashMovement.note" : "pos.cashMovement.noteOptional")}
        value={nota}
        onChange={(event) => setNota(event.target.value)}
        maxLength={NOTE_MAX}
        hint={ayudaNota}
      />

      {pideCodigo && (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t("pos.discount.code")}
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={codigo}
            onChange={(event) => {
              setCodigo(event.target.value.replace(/\D/g, ""));
              // El aviso es del intento que falló (p. ej. el código
              // equivocado): corregir el código lo quita.
              setError(null);
            }}
            error={errorCodigo}
            hint={t("pos.discount.codeHint")}
          />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={bloquea}>
          {enviando ? t("common.form.submitting") : t(textoBoton)}
        </Button>
        {/* «Cerrar» y no «Cancelar»: registrar no cierra el diálogo, para que
            el movimiento se vea en la lista de abajo. */}
        <Button type="button" variant="outline" onClick={onClose}>
          {t("common.dialog.close")}
        </Button>
      </div>
    </form>
  );
}

/** Un renglón de la lista: un movimiento o, desde F10-CASHREASON-08, un pago desde la caja. */
type ListItem =
  | { kind: "movement"; id: string; createdAt: string; movement: CashMovement }
  | { kind: "payment"; id: string; createdAt: string; payment: CashboxPayment };

/**
 * Los movimientos y los pagos del turno, del más nuevo al más viejo. El API
 * manda cada lista ya ordenada; aquí se intercalan por la hora (`sort` es
 * estable: dos a la misma hora quedan como llegaron). Un API anterior no
 * manda `payments`.
 */
function MovementList() {
  const { t } = useTranslation();
  const titleId = useId();
  const { data, isPending, isError } = useCashMovements();
  const renglones: ListItem[] = [
    ...(data?.movements ?? []).map((movement) => ({
      kind: "movement" as const,
      id: movement.id,
      createdAt: movement.createdAt,
      movement,
    })),
    ...(data?.payments ?? []).map((payment) => ({
      kind: "payment" as const,
      id: payment.id,
      createdAt: payment.createdAt,
      payment,
    })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2 border-t pt-4">
      <h3 id={titleId} className="font-medium">
        {t("pos.cashMovement.listTitle")}
      </h3>
      {isPending ? (
        <p className="text-muted-foreground text-sm">{t("common.form.loading")}</p>
      ) : isError ? (
        <p className="text-destructive text-sm">{t("pos.cashMovement.loadFailed")}</p>
      ) : renglones.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("pos.cashMovement.empty")}</p>
      ) : (
        <ul aria-label={t("pos.cashMovement.listTitle")} className="flex flex-col divide-y">
          {renglones.map((renglon) =>
            renglon.kind === "movement" ? (
              <MovementRow key={`m-${renglon.id}`} movimiento={renglon.movement} />
            ) : (
              <PaymentRow key={`p-${renglon.id}`} pago={renglon.payment} />
            ),
          )}
        </ul>
      )}
    </section>
  );
}

function MovementRow({ movimiento }: { movimiento: CashMovement }) {
  const { t, i18n } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);
  const codigoConfigurado = useCodigoConfigurado();
  const anular = useCancelCashMovement();
  const [anulando, setAnulando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [codigo, setCodigo] = useState("");
  const [error, setError] = useState<string | null>(null);

  const anulado = movimiento.status === "canceled";
  const entrada = movimiento.type === "in";
  // El signo a la vista, como los gastos del cierre: lo que entra suma, lo
  // que sale resta.
  const monto = formatMoney(Number(movimiento.amount), currency, locale);
  const importe = `${entrada ? "+" : "−"}${monto}`;
  // Anular una ENTRADA baja el esperado, igual que un retiro: pide el código
  // si el negocio lo tiene. Anular un retiro lo sube y nunca lo pide.
  const pideCodigo = entrada && codigoConfigurado;

  const abrirAnulacion = () => {
    setMotivo("");
    setCodigo("");
    setError(null);
    setAnulando(true);
  };

  return (
    <li className="flex flex-col gap-2 py-2 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2">
            <Badge variant={entrada ? "success" : "default"}>
              {t(`pos.cashMovement.type.${movimiento.type}`)}
            </Badge>
            {/* Un movimiento del catálogo dice su categoría, no el motivo fijo
                que guarda (F10-CASHCAT: entradas y retiros). */}
            <span className="font-medium">
              {movimiento.category?.name ??
                t(`pos.cashMovement.reasons.${movimiento.type}.${movimiento.reason}`)}
            </span>
            {anulado && <Badge variant="destructive">{t("pos.cashMovement.canceled")}</Badge>}
          </p>
          <p className="text-muted-foreground text-xs">
            {formatBusinessTime(movimiento.createdAt, i18n.language, timeZone)}
            {" · "}
            {t("pos.cashMovement.by", { name: movimiento.createdBy.name })}
          </p>
          {movimiento.note !== null && movimiento.note !== "" && (
            <p className="break-words text-muted-foreground text-xs">{movimiento.note}</p>
          )}
          {anulado && (
            <p className="break-words text-destructive text-xs">
              {t("pos.cashMovement.canceledBy", {
                name: movimiento.canceledBy?.name ?? "",
                reason: movimiento.cancelReason ?? "",
              })}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={cn(
              "font-medium tabular-nums",
              anulado && "text-muted-foreground line-through",
            )}
          >
            {importe}
          </span>
          {/* Un movimiento anulado ya no se anula, ni una «Devolución de
              venta» (su venta ya está cancelada): el API lo rechaza y el
              botón mentiría. */}
          {!anulado && movimiento.reason !== "sale_refund" && (
            <RowAction intent="delete" onClick={abrirAnulacion}>
              {t("pos.cashMovement.cancel")}
            </RowAction>
          )}
        </div>
      </div>

      {anulando && (
        <ConfirmDialog
          title={t(entrada ? "pos.cashMovement.cancelTitleIn" : "pos.cashMovement.cancelTitleOut", {
            amount: monto,
          })}
          body={t("pos.cashMovement.cancelBody")}
          confirmLabel={t("pos.cashMovement.cancelConfirm")}
          cancelLabel={t("common.form.cancel")}
          busy={anular.isPending}
          confirmDisabled={
            motivo.trim().length < CANCEL_REASON_MIN || (pideCodigo && !isDiscountCode(codigo))
          }
          {...(error !== null && { error })}
          onCancel={() => setAnulando(false)}
          onConfirm={() => {
            setError(null);
            anular.mutate(
              {
                id: movimiento.id,
                reason: motivo.trim(),
                ...(pideCodigo && { code: codigo }),
              },
              {
                onSuccess: () => setAnulando(false),
                onError: (e) => setError(e.message || t("pos.cashMovement.cancelFailed")),
              },
            );
          }}
        >
          <TextField
            label={t("pos.cashMovement.cancelReason")}
            value={motivo}
            maxLength={NOTE_MAX}
            placeholder={t("pos.cashMovement.cancelReasonPlaceholder")}
            onChange={(event) => setMotivo(event.target.value)}
          />
          {pideCodigo && (
            <TextField
              label={t("pos.discount.code")}
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              value={codigo}
              onChange={(event) => {
                setCodigo(event.target.value.replace(/\D/g, ""));
                setError(null);
              }}
              error={
                codigo !== "" && !isDiscountCode(codigo) ? t("pos.discount.codeInvalid") : undefined
              }
              hint={t("pos.discount.codeHint")}
            />
          )}
        </ConfirmDialog>
      )}
    </li>
  );
}

/**
 * F10-CASHREASON-08 — un pago desde la caja: «Pago · Hielo · −$80.00». Es un
 * gasto, no un movimiento: se anula con su propio endpoint, sin código
 * (anular devuelve el dinero al esperado), y solo si el API lo marca
 * `cancelable` (es tuyo y tu turno sigue abierto). El que registró otra
 * persona se ve, pero no se anula desde aquí.
 */
function PaymentRow({ pago }: { pago: CashboxPayment }) {
  const { t, i18n } = useTranslation();
  const locale = useAuthStore((s) => s.user?.locale ?? "es");
  const currency = (useAuthStore((s) => s.user?.tenant.currency) ?? "MXN") as Currency;
  const timeZone = useAuthStore((s) => s.user?.tenant?.timezone);
  const anular = useCancelCashboxPayment();
  const [anulando, setAnulando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);

  const anulado = pago.status === "canceled";
  const monto = formatMoney(Number(pago.amount), currency, locale);
  // Sin nota, la descripción del gasto ES el nombre de la categoría: no se repite.
  const conNota = pago.description !== "" && pago.description !== pago.category.name;

  return (
    <li className="flex flex-col gap-2 py-2 text-sm" data-testid={`cashbox-payment-${pago.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2">
            <Badge variant="warning">{t("pos.cashMovement.type.payment")}</Badge>
            <span className="font-medium">{pago.category.name}</span>
            {anulado && <Badge variant="destructive">{t("pos.cashMovement.canceled")}</Badge>}
          </p>
          <p className="text-muted-foreground text-xs">
            {formatBusinessTime(pago.createdAt, i18n.language, timeZone)}
            {" · "}
            {t("pos.cashMovement.by", { name: pago.createdBy.name })}
            {" · "}
            {pago.folio}
          </p>
          {conNota && (
            <p className="break-words text-muted-foreground text-xs">{pago.description}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={cn(
              "font-medium tabular-nums",
              anulado && "text-muted-foreground line-through",
            )}
          >
            −{monto}
          </span>
          {pago.cancelable && !anulado && (
            <RowAction
              intent="delete"
              onClick={() => {
                setMotivo("");
                setError(null);
                setAnulando(true);
              }}
            >
              {t("pos.cashMovement.cancel")}
            </RowAction>
          )}
        </div>
      </div>

      {anulando && (
        <ConfirmDialog
          title={t("pos.cashMovement.cancelTitlePayment", { amount: monto })}
          body={t("pos.cashMovement.cancelBodyPayment")}
          confirmLabel={t("pos.cashMovement.cancelConfirmPayment")}
          cancelLabel={t("common.form.cancel")}
          busy={anular.isPending}
          confirmDisabled={motivo.trim().length < CANCEL_REASON_MIN}
          {...(error !== null && { error })}
          onCancel={() => setAnulando(false)}
          onConfirm={() => {
            setError(null);
            anular.mutate(
              { id: pago.id, reason: motivo.trim() },
              {
                onSuccess: () => setAnulando(false),
                onError: (e) => setError(e.message || t("pos.cashMovement.cancelPaymentFailed")),
              },
            );
          }}
        >
          <TextField
            label={t("pos.cashMovement.cancelReason")}
            value={motivo}
            maxLength={NOTE_MAX}
            placeholder={t("pos.cashMovement.cancelReasonPlaceholder")}
            onChange={(event) => setMotivo(event.target.value)}
          />
        </ConfirmDialog>
      )}
    </li>
  );
}
