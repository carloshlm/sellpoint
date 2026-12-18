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
 *  · **general, 512 KB**: lo más grande que manda la app sin ser un archivo es
 *    un movimiento o un conteo de 500 renglones (unos 125 KB); el resto de
 *    cuerpos son de unos pocos KB;
 *  · **archivo, 7 MB**: no hay multipart, todas las subidas viajan dentro del
 *    JSON. Productos e inventario aceptan hasta 5 MB de texto y el logotipo
 *    hasta 2 MB en base64; 5 MB en base64 son ~6.7 MB, y se deja el parser un
 *    poco por encima para que el 413 que ve el usuario venga del service con
 *    su mensaje, no del parser. Solo lo ven las rutas de archivo y solo con
 *    una sesión válida (ver `body-parsers.ts`).
 */
export const JSON_BODY_LIMIT = "512kb";
export const FILE_BODY_LIMIT = "7mb";
