import type { RestaurantOrderDetail } from "@sellpoint/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { apiErrorMessage } from "@/lib/api-error-message";
import { useChangeRestaurantGuests } from "@/lib/restaurant/hooks";
import { GuestsForm, QUICK_GUESTS_MAX } from "./guests-form";
import { useOrderNotice } from "./order-notice";

/**
 * F9-RESTO-35 — «Cambiar», junto a «3 personas»: arriman una silla para
 * alguien más, o alguien se fue. Los lugares de la mesa son una referencia;
 * la cuenta acepta de 1 a 30.
 *
 * El diálogo es el molde de abrir una mesa (`GuestsForm`): del 1 al 8 con un
 * toque y, si son más, tecleado. Tocar las mismas personas que ya son solo
 * cierra. Si alguien con cosas pedidas se quedaría fuera, el 422 del API
 * (`restaurant.guests_below_seats`) se ve dentro del diálogo. Al guardar, la
 * cuenta trae sus personas nuevas y «¿Para quién?» ya ofrece a la persona
 * que se sumó.
 */
export function ChangeGuestsButton({
  order,
  tablesLabel,
}: {
  order: RestaurantOrderDetail;
  tablesLabel: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0 py-0"
        aria-label={t("restaurant.order.guestsEdit.open")}
        onClick={() => setOpen(true)}
      >
        {t("restaurant.order.guestsEdit.openShort")}
      </Button>
      {open && (
        <ChangeGuestsDialog
          order={order}
          tablesLabel={tablesLabel}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ChangeGuestsDialog({
  order,
  tablesLabel,
  onClose,
}: {
  order: RestaurantOrderDetail;
  tablesLabel: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const change = useChangeRestaurantGuests(order.id);
  const { clear } = useOrderNotice();
  const title = t("restaurant.order.guestsEdit.title", { name: tablesLabel });

  const cambiar = (guests: number) => {
    if (guests === order.guests) {
      onClose();
      return;
    }
    change.mutate(
      { guests },
      {
        // Sin aviso propio: el encabezado ya dice cuántas son. El aviso que
        // hubiera ya no habla de lo último que se hizo.
        onSuccess: () => {
          clear();
          onClose();
        },
      },
    );
  };

  return (
    <Dialog open onClose={onClose} title={title}>
      <div className="flex flex-col gap-4">
        <p className="text-sm">{t("restaurant.order.guestsEdit.body", { count: order.guests })}</p>
        <GuestsForm
          label={title}
          quick={QUICK_GUESTS_MAX}
          current={order.guests}
          submitLabel={t("common.form.save")}
          pending={change.isPending}
          error={
            change.isError
              ? apiErrorMessage(t, change.error, "restaurant.order.guestsEdit.failed")
              : null
          }
          onPick={cambiar}
          onCancel={onClose}
        />
      </div>
    </Dialog>
  );
}
