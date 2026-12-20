#!/usr/bin/env python3
"""F10-SEC2-12 — los avisos altos y críticos de las dependencias del API.

`pnpm audit` revisa todo el monorepo aunque se le pida un solo paquete. Este
filtro lee su salida en JSON (`pnpm audit --prod --json`) y se queda con los
avisos que llegan al API (rutas que empiezan con `apps__api`).

Cada aviso sale como una advertencia de GitHub Actions (`::warning::`). Termina
en 1 si hay alguno, para que el paso quede marcado; en el CI corre con
`continue-on-error`, así que un aviso nuevo no frena el despliegue.

Uso: audit-api.py <audit.json>
"""

import json
import sys

SEVERIDADES = ("critical", "high")


def avisos_del_api(reporte):
    encontrados = {}
    for aviso in reporte.get("advisories", {}).values():
        if aviso.get("severity") not in SEVERIDADES:
            continue
        for hallazgo in aviso.get("findings", []):
            if any(ruta.startswith("apps__api") for ruta in hallazgo.get("paths", [])):
                clave = (aviso["module_name"], hallazgo.get("version", "?"))
                encontrados[clave] = (aviso["severity"], aviso.get("url", ""))
    return encontrados


def main():
    if len(sys.argv) != 2:
        print("uso: audit-api.py <audit.json>", file=sys.stderr)
        return 2
    try:
        with open(sys.argv[1], encoding="utf-8") as archivo:
            reporte = json.load(archivo)
    except (OSError, ValueError) as error:
        print(f"::warning::No se pudo leer el reporte de pnpm audit: {error}")
        return 1

    encontrados = avisos_del_api(reporte)
    if not encontrados:
        print("API: ningún aviso alto ni crítico en las dependencias de producción")
        return 0
    for (modulo, version), (severidad, url) in sorted(encontrados.items()):
        print(f"::warning::Dependencia del API con aviso {severidad}: {modulo}@{version} {url}")
    print(f"API: {len(encontrados)} avisos altos o críticos")
    return 1


if __name__ == "__main__":
    sys.exit(main())
