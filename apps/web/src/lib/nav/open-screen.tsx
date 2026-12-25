import { useRouterState } from "@tanstack/react-router";
import * as React from "react";
import { useTranslation } from "react-i18next";
import type { Menu } from "./menu";
import { buildTrail, type OpenScreen, type ScreenPath, type Trail } from "./trail";

/**
 * F10-TRAIL — cómo una pantalla le dice su nombre a la barra de arriba. La
 * barra vive en `AppLayout`, por ENCIMA de la pantalla: no puede leer sus datos,
 * y repetir aquí cada consulta pediría datos que el rol quizá no puede ver.
 *
 * Son dos contextos para que quien avisa no se repinte cuando el nombre cambia.
 */
const OpenScreenContext = React.createContext<OpenScreen | null>(null);
const SetOpenScreenContext = React.createContext<(screen: OpenScreen | null) => void>(() => {});

export function OpenScreenProvider({ children }: { children: React.ReactNode }) {
  const [screen, setScreen] = React.useState<OpenScreen | null>(null);
  return (
    <SetOpenScreenContext.Provider value={setScreen}>
      <OpenScreenContext.Provider value={screen}>{children}</OpenScreenContext.Provider>
    </SetOpenScreenContext.Provider>
  );
}

/**
 * El nombre de la pantalla abierta, cuando sale de los datos («SAL-000023») o
 * de su dirección, y de dónde cuelga si eso también depende de los datos.
 * `null` mientras cargan.
 */
export function useOpenScreen(screen: OpenScreen | null) {
  const setScreen = React.useContext(SetOpenScreenContext);
  // Por contenido: quien llama arma el objeto en cada pintada.
  const content = JSON.stringify(screen);
  // Antes de pintar, para que la barra no parpadee.
  React.useLayoutEffect(() => {
    setScreen(JSON.parse(content) as OpenScreen | null);
    return () => setScreen(null);
  }, [content, setScreen]);
}

/** Dónde está la pantalla abierta. */
export function useTrail(menu: Menu): Trail {
  const { t } = useTranslation();
  const path = useRouterState({ select: (state) => state.matches.at(-1)?.fullPath });
  const open = React.useContext(OpenScreenContext);
  return buildTrail({ path: path as ScreenPath | undefined, menu, open, t });
}
