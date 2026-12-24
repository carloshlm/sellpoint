import { readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { Injectable, Logger } from "@nestjs/common";
import { type CountryResponse, Reader } from "mmdb-lib";

const DATABASE = "@ip-location-db/geo-whois-asn-country-mmdb/geo-whois-asn-country.mmdb";

/**
 * Las redes que no son de ningún país. Se descartan antes de buscar porque la
 * base trae algunas con dueño: dice que 192.168.1.20 es de Australia.
 */
const LOCAL_NETWORKS = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  LOCAL_NETWORKS.addSubnet(network, prefix, "ipv4");
}
LOCAL_NETWORKS.addAddress("::1", "ipv6");
LOCAL_NETWORKS.addSubnet("fc00::", 7, "ipv6");
LOCAL_NETWORKS.addSubnet("fe80::", 10, "ipv6");

/** Esta base guarda el código suelto, no el registro completo de las de MaxMind. */
type CountryRow = CountryResponse & { readonly country_code?: string };

/**
 * De qué país es una dirección IP, con una base que viene en el paquete: la
 * dirección de una persona nunca sale a un servicio de terceros.
 *
 * Solo el país a propósito: la ciudad de una IP falla seguido, sobre todo en un
 * celular, y mandaría a sospechar de quien entró desde su propia tienda. La base
 * se actualiza con su versión en `package.json`.
 */
@Injectable()
export class IpCountryService {
  private readonly logger = new Logger(IpCountryService.name);
  /** `undefined`: todavía no se lee. `null`: no se pudo. */
  private reader: Reader<CountryRow> | null | undefined;

  /** «MX», o `null` si no se sabe: una red local, o una dirección que nadie registró. */
  lookup(ip: string | null): string | null {
    const version = ip ? isIP(ip) : 0;
    if (!ip || version === 0 || LOCAL_NETWORKS.check(ip, version === 6 ? "ipv6" : "ipv4")) {
      return null;
    }
    // Se lee la primera vez que alguien la usa: son 8 MB en memoria.
    if (this.reader === undefined) {
      this.reader = this.open();
    }
    return this.reader?.get(ip)?.country_code ?? null;
  }

  /** Sin la base se pierde una columna; no puede tirar la pantalla ni el API. */
  private open(): Reader<CountryRow> | null {
    try {
      return new Reader(readFileSync(require.resolve(DATABASE)));
    } catch (error) {
      this.logger.error("No se pudo leer la base de países por IP", error);
      return null;
    }
  }
}
