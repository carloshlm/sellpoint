import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useKeptBranch } from "@/lib/nav/kept-filters";
import { useTrail } from "@/lib/nav/open-screen";
import type { TrailLevel } from "@/lib/nav/trail";
import { useMenu } from "@/lib/nav/use-menu";

/**
 * F10-TRAIL — en qué nivel estás y cómo subir (Carlos, 2026-12-25):
 * «Reportes › Costo contra precio › Vendidos bajo su costo».
 *
 * Con ancho se ven todos los niveles; sin él, una flecha con el de arriba. Lo
 * decide el ancho de la BARRA (`@container`), no el de la pantalla: en una
 * tableta con el menú abierto queda tan poco como en un celular.
 */
export function ScreenTrail() {
  const { t } = useTranslation();
  const trail = useTrail(useMenu());
  useKeptBranch(trail);
  const up = trail.parents.at(-1);
  if (up === undefined) return null;

  return (
    <nav
      aria-label={t("common.layout.trail.label")}
      data-slot="screen-trail"
      className="@container min-w-0 flex-1 text-sm"
    >
      <ol className="@md:flex hidden min-w-0 items-center">
        {trail.parents.map((level, index) => (
          <li key={level.to} className={`flex items-center ${shrinkOf(level.label)}`}>
            {index > 0 && <Separator />}
            <LevelLink level={level} className="block truncate py-2">
              {level.label}
            </LevelLink>
          </li>
        ))}
        {trail.current !== undefined && (
          <li className={`flex items-center ${shrinkOf(trail.current)}`}>
            <Separator />
            <span aria-current="page" className="truncate font-semibold">
              {trail.current}
            </span>
          </li>
        )}
      </ol>
      <LevelLink
        level={up}
        label={t("common.layout.trail.up", { level: up.label })}
        // `h-11`: el dedo necesita 44 px.
        className="@md:hidden flex h-11 w-fit max-w-full items-center gap-0.5 pr-2 font-medium"
      >
        <ChevronLeft className="size-5 shrink-0" aria-hidden="true" />
        <span className="truncate">{up.label}</span>
      </LevelLink>
    </nav>
  );
}

/**
 * Quién se acorta cuando no caben todos: primero los nombres largos (un
 * paciente, un producto). Un folio o «Productos» cortados no dicen nada, así
 * que solo ceden cuando los largos ya no dan más.
 */
const shrinkOf = (label: string) => (label.length > 16 ? "min-w-20 shrink-[9999]" : "min-w-0");

function Separator() {
  return <ChevronRight className="mx-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

function LevelLink({
  level,
  label,
  className,
  children,
}: {
  level: TrailLevel;
  label?: string;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      to={level.to as LinkProps["to"]}
      search={level.search as LinkProps["search"]}
      // Exacto: si no, el router marca el nivel de arriba como la pantalla abierta.
      activeOptions={{ exact: true }}
      aria-label={label}
      title={level.label}
      className={`rounded-md text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring ${className}`}
    >
      {children}
    </Link>
  );
}
