/**
 * El país en el idioma de la interfaz: «MX» → «México». El código tal cual si
 * el navegador no lo conoce, y `null` si no se sabe de dónde fue.
 */
export function countryName(code: string | null, language: string): string | null {
  if (!code) {
    return null;
  }
  try {
    return new Intl.DisplayNames([language], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}
