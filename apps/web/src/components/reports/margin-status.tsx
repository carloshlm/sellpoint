import type { MarginStatus } from "@sellpoint/shared";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** Cada estado con su color. */
const STATUS_VARIANTS: Record<MarginStatus, ComponentProps<typeof Badge>["variant"]> = {
  loss: "destructive",
  "break-even": "warning",
  low: "warning",
  healthy: "success",
  "no-cost": "default",
  "no-price": "default",
};

export function MarginStatusBadge({ status }: { status: MarginStatus }) {
  const { t } = useTranslation();
  return <Badge variant={STATUS_VARIANTS[status]}>{t(`reports.margins.statuses.${status}`)}</Badge>;
}
