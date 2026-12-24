/** `%`, `_` y `\` valen como texto literal dentro de un LIKE. */
export function likePattern(needle: string): string {
  return `%${needle.replace(/[\\%_]/g, "\\$&")}%`;
}
