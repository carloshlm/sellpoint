import {
  PAYMENT_METHODS,
  type PaymentMethod,
  SALE_CHANNEL_KINDS,
  SALE_CHANNEL_NAME_MAX,
  SALE_CHANNELS_MAX,
  type SaleChannel,
  type SaleChannelInput,
  type SaleChannelKind,
} from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ROW_ACTIONS_CELL, RowAction, RowActionsHead } from "@/components/ui/row-action";
import { SuccessNotice } from "@/components/ui/success-notice";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ApiError } from "@/lib/api";
import {
  useCreateSaleChannel,
  useDeleteSaleChannel,
  useSaleChannels,
  useUpdateSaleChannel,
} from "@/lib/pos/hooks";
import {
  type SuggestedChannel,
  suggestedChannels,
  untakenSuggestions,
} from "@/lib/pos/suggested-channels";
import type { AuthUser } from "@/stores/auth.store";

/**
 * F10-CHANNEL-08 — «Canales de venta» en Mi perfil.
 *
 * El catálogo de por dónde llega cada venta: el mostrador, para llevar, una
 * aplicación de reparto. Es del núcleo, no de un módulo: sirve igual a un
 * restaurante que a una farmacia que vende por aplicación. Sin canales, la
 * caja cobra como siempre y nadie nota la función.
 *
 * Listado en tabla (molde: Categorías de gasto) y formulario en tarjeta
 * (molde: Servicios). Un canal en uso no se borra: el API responde 409 y su
 * mensaje se muestra tal cual, porque dice qué hacer (desactivarlo). Sin
 * `tenants:manage` la tarjeta no existe y ni siquiera pide el catálogo.
 */
export function SaleChannelsSettings({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const visible = user.permissions.includes("tenants:manage");
  const { data, isError } = useSaleChannels(visible);
  const updateChannel = useUpdateSaleChannel();
  const deleteChannel = useDeleteSaleChannel();
  const [editing, setEditing] = useState<SaleChannel | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<SaleChannel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!visible) {
    return null;
  }

  const k = (sufijo: string, opciones?: Record<string, unknown>) =>
    t(`pos.channels.${sufijo}`, opciones);
  const rows = data ?? [];
  const lleno = rows.length >= SALE_CHANNELS_MAX;
  const falla = (apiError: ApiError) =>
    setError(apiError.statusCode === 0 ? t("common.errors.network") : apiError.message);
  const limpiarAvisos = () => {
    setError(null);
    setNotice(null);
  };
  const cerrarForm = () => {
    setCreating(false);
    setEditing(null);
  };

  return (
    <Card data-testid="sale-channels-settings">
      <CardHeader>
        <CardTitle>{k("title")}</CardTitle>
        <CardDescription>{k("subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {isError && (
          <p role="alert" className="text-destructive text-sm">
            {t("common.errors.network")}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {error}
          </p>
        )}
        {notice && <SuccessNotice testId="sale-channels-notice">{notice}</SuccessNotice>}

        {data !== undefined && !creating && !editing && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={lleno}
              onClick={() => {
                limpiarAvisos();
                setCreating(true);
              }}
            >
              {k("add")}
            </Button>
            {lleno && (
              <span className="text-muted-foreground text-xs">
                {k("limit", { max: SALE_CHANNELS_MAX })}
              </span>
            )}
          </div>
        )}

        {(creating || editing) && (
          <Card>
            <CardHeader>
              <CardTitle>{k(editing ? "editTitle" : "createTitle")}</CardTitle>
            </CardHeader>
            <CardContent>
              <SaleChannelForm
                key={editing?.id ?? "create"}
                channel={editing ?? undefined}
                taken={rows}
                country={user.tenant.country}
                onDone={(saved) => {
                  cerrarForm();
                  setNotice(k("saved", { name: saved.name }));
                }}
                onCancel={cerrarForm}
                onError={falla}
              />
            </CardContent>
          </Card>
        )}

        {data !== undefined &&
          (rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">{k("empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-2">{k("columns.name")}</TableHead>
                  <TableHead className="px-2">{k("columns.kind")}</TableHead>
                  <TableHead className="px-2">{k("columns.payment")}</TableHead>
                  <TableHead className="px-2">{k("columns.status")}</TableHead>
                  <RowActionsHead className="px-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((channel) => (
                  <TableRow key={channel.id} data-testid={`sale-channel-${channel.id}`}>
                    <TableCell className="px-2 font-medium">{channel.name}</TableCell>
                    <TableCell className="px-2">{k(`kinds.${channel.kind}`)}</TableCell>
                    <TableCell className="px-2">
                      {channel.defaultPaymentMethod === null
                        ? k("noPayment")
                        : t(`pos.payment.${channel.defaultPaymentMethod}`)}
                    </TableCell>
                    <TableCell className="px-2">
                      <div className="flex flex-wrap gap-1">
                        <Badge variant={channel.isActive ? "success" : "default"}>
                          {k(channel.isActive ? "status.active" : "status.inactive")}
                        </Badge>
                        {channel.isDefault && <Badge>{k("status.default")}</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className={`px-2 ${ROW_ACTIONS_CELL}`}>
                      <RowAction
                        intent="edit"
                        onClick={() => {
                          limpiarAvisos();
                          setCreating(false);
                          setEditing(channel);
                        }}
                      />
                      <RowAction
                        intent={channel.isActive ? "deactivate" : "reactivate"}
                        disabled={updateChannel.isPending}
                        onClick={() => {
                          limpiarAvisos();
                          updateChannel.mutate(
                            { id: channel.id, input: { isActive: !channel.isActive } },
                            { onError: falla },
                          );
                        }}
                      />
                      <RowAction
                        intent="delete"
                        onClick={() => {
                          limpiarAvisos();
                          setDeleting(channel);
                        }}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ))}

        {deleting && (
          <ConfirmDialog
            title={k("delete.title", { name: deleting.name })}
            body={k("delete.body")}
            confirmLabel={k("delete.confirm")}
            cancelLabel={t("common.form.cancel")}
            busy={deleteChannel.isPending}
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              const objetivo = deleting;
              deleteChannel.mutate(objetivo.id, {
                onSuccess: () => setNotice(k("delete.done", { name: objetivo.name })),
                onError: falla,
                onSettled: () => setDeleting(null),
              });
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Alta y edición en el MISMO formulario. Al dar de alta, las sugerencias del
 * país llenan nombre, tipo y método de pago de un toque; las que el negocio ya
 * tiene no se ofrecen.
 */
function SaleChannelForm({
  channel,
  taken,
  country,
  onDone,
  onCancel,
  onError,
}: {
  channel?: SaleChannel;
  taken: readonly Pick<SaleChannel, "name" | "kind">[];
  country: string | null;
  onDone: (saved: SaleChannel) => void;
  onCancel: () => void;
  onError: (error: ApiError) => void;
}) {
  const { t } = useTranslation();
  const k = (sufijo: string) => t(`pos.channels.${sufijo}`);
  const createChannel = useCreateSaleChannel();
  const updateChannel = useUpdateSaleChannel();
  const busy = createChannel.isPending || updateChannel.isPending;
  const [name, setName] = useState(channel?.name ?? "");
  const [kind, setKind] = useState<SaleChannelKind>(channel?.kind ?? "other");
  const [payment, setPayment] = useState<PaymentMethod | "">(channel?.defaultPaymentMethod ?? "");
  const [isDefault, setIsDefault] = useState(channel?.isDefault ?? false);
  const [isActive, setIsActive] = useState(channel?.isActive ?? true);
  const [nameError, setNameError] = useState<string | undefined>(undefined);

  // Las que el negocio ya tiene no se ofrecen: un genérico por su tipo, una
  // aplicación de reparto por su nombre (`untakenSuggestions`).
  const sugerencias =
    channel === undefined ? untakenSuggestions(suggestedChannels(country, t), taken) : [];
  const usar = (s: SuggestedChannel) => {
    setName(s.name);
    setKind(s.kind);
    setPayment(s.defaultPaymentMethod ?? "");
    setNameError(undefined);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const limpio = name.trim();
    if (limpio === "") {
      setNameError(k("form.nameRequired"));
      return;
    }
    const input: SaleChannelInput = {
      name: limpio,
      kind,
      defaultPaymentMethod: payment === "" ? null : payment,
      isDefault,
      isActive,
    };
    const handlers = { onSuccess: onDone, onError };
    if (channel) {
      updateChannel.mutate({ id: channel.id, input }, handlers);
      return;
    }
    createChannel.mutate(input, handlers);
  };

  const titulo = k(channel ? "editTitle" : "createTitle");

  return (
    <form aria-label={titulo} onSubmit={submit} noValidate className="flex flex-col gap-4">
      {sugerencias.length > 0 && (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 text-muted-foreground text-xs">{k("form.suggestions")}</legend>
          <div className="flex flex-wrap gap-2">
            {sugerencias.map((s) => (
              <Button
                key={s.name}
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => usar(s)}
              >
                {s.name}
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={k("form.name")}
          hint={k("form.nameHint")}
          value={name}
          maxLength={SALE_CHANNEL_NAME_MAX}
          error={nameError}
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
            setNameError(undefined);
          }}
          required
        />
        <SelectField
          label={k("form.kind")}
          value={kind}
          disabled={busy}
          options={SALE_CHANNEL_KINDS.map((value) => ({ value, label: k(`kinds.${value}`) }))}
          onChange={(event) => setKind(event.target.value as SaleChannelKind)}
        />
        <SelectField
          label={k("form.payment")}
          hint={k("form.paymentHint")}
          value={payment}
          disabled={busy}
          options={[
            { value: "", label: k("form.paymentNone") },
            ...PAYMENT_METHODS.map((value) => ({ value, label: t(`pos.payment.${value}`) })),
          ]}
          onChange={(event) => setPayment(event.target.value as PaymentMethod | "")}
        />
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <Checkbox
            id="sale-channel-default"
            checked={isDefault}
            disabled={busy}
            onCheckedChange={(checked) => setIsDefault(checked === true)}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor="sale-channel-default">{k("form.isDefault")}</Label>
            <p className="text-muted-foreground text-xs">{k("form.isDefaultHint")}</p>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <Checkbox
            id="sale-channel-active"
            checked={isActive}
            disabled={busy}
            onCheckedChange={(checked) => setIsActive(checked === true)}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor="sale-channel-active">{k("form.isActive")}</Label>
            <p className="text-muted-foreground text-xs">{k("form.isActiveHint")}</p>
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? t("common.form.submitting") : t("common.form.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          {t("common.form.cancel")}
        </Button>
      </div>
    </form>
  );
}
