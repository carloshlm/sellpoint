/**
 * Formateador de nestjs-i18n que inserta los argumentos sin dejar que el texto
 * de una persona se lea como plantilla.
 *
 * nestjs-i18n inserta los argumentos y DESPUÉS resuelve las referencias
 * `$t(clave)` del resultado. Un nombre escrito como `$t(emails.x.subject)`
 * se reemplazaba por esa traducción. Aquí cada valor insertado lleva un
 * carácter invisible (U+2060, «word joiner») entre `$` y `t(`: se ve igual, y
 * la referencia ya no coincide. Las referencias de la plantilla misma (las
 * que escribimos nosotros) no se tocan.
 *
 * Reproduce la sintaxis que ya usaba el proyecto con `string-format`:
 * `{nombre}`, `{a.b}`, `{0}` y `{{`/`}}` para llaves literales.
 */
const WORD_JOINER = "\u2060";

export function neutralizeTemplateReferences(value: string): string {
  return value.replaceAll("$t(", `$${WORD_JOINER}t(`);
}

function lookup(args: readonly unknown[], key: string): unknown {
  const parts = key.split(".");
  const path = /^\d+$/.test(parts[0] ?? "") ? parts : ["0", ...parts];
  let current: unknown = args;
  for (const part of path) {
    if (current === null || current === undefined || !(part in Object(current))) {
      return "";
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current ?? "";
}

export function safeFormatter(template: string, ...args: unknown[]): string {
  return template.replace(/([{}])\1|\{(.*?)\}/g, (_match, literal: string | undefined, key) => {
    if (literal !== undefined) {
      return literal;
    }
    const value = lookup(args, key as string);
    return neutralizeTemplateReferences(String(value));
  });
}
