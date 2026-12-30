import { BadRequestException } from "@nestjs/common";
import { PRODUCT_NAME_MAX, VARIANT_NAME_MAX } from "@sellpoint/shared";

/**
 * Para EDITAR: el tope del nombre se revisa solo si el nombre CAMBIA.
 *
 * El formulario reenvía el nombre en cada guardado, y hay productos con uno más
 * largo, de cuando el tope era 200 o de una importación, que no lo revisaba.
 * Pedir que se acorten para poder cambiarles el precio los dejaría atorados.
 *
 * Una variante conserva su propio tope: su nombre lleva también sus valores.
 *
 * El error sale con la misma forma que el de `ZodValidationPipe`, para que el
 * formulario lo pinte en su campo igual que en el alta.
 */
export function assertNameChange(
  next: string | undefined,
  current: { name: string; modelId: string | null },
): void {
  const max = current.modelId === null ? PRODUCT_NAME_MAX : VARIANT_NAME_MAX;
  if (next === undefined || next === current.name || next.length <= max) {
    return;
  }
  throw new BadRequestException({
    message: "products.invalid_body",
    errors: [{ key: "name", message: "validation.max_length", args: { max } }],
  });
}
