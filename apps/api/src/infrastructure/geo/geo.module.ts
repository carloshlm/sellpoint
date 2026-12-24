import { Module } from "@nestjs/common";
import { IpCountryService } from "./ip-country.service";

@Module({ providers: [IpCountryService], exports: [IpCountryService] })
export class GeoModule {}
