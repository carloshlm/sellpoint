/** Sin acentos ni mayúsculas: quien busca «jabon» quiere «Jabón». */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}
