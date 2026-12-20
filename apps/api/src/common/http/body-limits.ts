/**
 * Los topes del cuerpo (body), en UN solo lugar: los aplican `main.ts` en
 * producción y `startTestApp` en los e2e, por medio de `applyBodyParsers`. Si
 * vivieran separados, un test podría pasar con un límite que producción
 * rechaza —o al revés, que fue lo que pasó con el logotipo del ticket
 * (2026-09-04).
 *
 * Por qué dos topes: el parser de JSON lee el cuerpo ENTERO a memoria antes de
 * que corra cualquier guard, en cualquier ruta (existan o no). Un tope grande
 * global deja a cualquiera, sin sesión, mandar megas a cada petición. Por eso:
 *
 *  · **general, 512 KB**: lo más grande que manda la pantalla sin ser un
 *    archivo es un movimiento, una compra o una venta de 500 renglones (unos
 *    100 KB con datos reales); el resto de cuerpos son de unos pocos KB. Se
 *    revisó si podía bajar a 256 KB (F10-SEC2-28) midiendo cada cuerpo con
 *    TODOS sus campos al máximo que acepta su esquema: una recepción de 500
 *    renglones con notas de 500 caracteres mide ~340 KB y una orden médica de
 *    500 renglones con la dosis de 500 caracteres en cada uno, ~316 KB.
 *    256 KB cortaría cuerpos válidos; 512 KB les deja ~1.5 veces de margen.
 *    Lo único que pasa de 512 KB es lo que nadie teclea: esos mismos textos
 *    escritos solo con acentos (dos bytes cada uno, ~585 KB) o el reemplazo
 *    masivo de líneas de un documento (`PUT /inventory/documents/:id/lines`)
 *    con 50 renglones de desglose en cada línea (~2.2 MB), que la pantalla no
 *    usa: guarda el desglose línea por línea;
 *  · **archivo, 7 MB**: no hay multipart, todas las subidas viajan dentro del
 *    JSON. Productos e inventario aceptan hasta 5 MB de texto y el logotipo
 *    hasta 2 MB en base64; 5 MB en base64 son ~6.7 MB, y se deja el parser un
 *    poco por encima para que el 413 que ve el usuario venga del service con
 *    su mensaje, no del parser. Solo lo ven las rutas de archivo y solo con
 *    una sesión vigente (ver `body-parsers.ts`);
 *  · **formulario urlencoded, 100 KB**: el mismo tope que ponía Nest por
 *    omisión. La app no manda formularios; se deja para no cambiar lo que
 *    hoy funciona, pero con sus errores traducidos (413/415, no 500).
 */
export const JSON_BODY_LIMIT = "512kb";
export const FILE_BODY_LIMIT = "7mb";
export const URLENCODED_BODY_LIMIT = "100kb";
