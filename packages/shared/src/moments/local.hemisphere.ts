/**
 * Hemisphere inferred from an IANA time zone, for hemisphere-aware moments.
 * Zones near the equator or outside the lists below return `undefined` (no
 * hemisphere), so hemisphere-targeted moments simply do not match there.
 */
import type { MomentHemisphere } from "@bigbud/contracts/moments/feed";

const SOUTH_PREFIXES = ["Australia/", "Antarctica/", "America/Argentina/", "Brazil/", "Chile/"];
const SOUTH_ZONES = new Set([
  "NZ",
  "NZ-CHAT",
  "Africa/Blantyre",
  "Africa/Brazzaville",
  "Africa/Bujumbura",
  "Africa/Dar_es_Salaam",
  "Africa/Gaborone",
  "Africa/Harare",
  "Africa/Johannesburg",
  "Africa/Kigali",
  "Africa/Kinshasa",
  "Africa/Lubumbashi",
  "Africa/Luanda",
  "Africa/Lusaka",
  "Africa/Maputo",
  "Africa/Maseru",
  "Africa/Mbabane",
  "Africa/Nairobi",
  "Africa/Windhoek",
  "America/Araguaina",
  "America/Asuncion",
  "America/Bahia",
  "America/Belem",
  "America/Campo_Grande",
  "America/Cuiaba",
  "America/Fortaleza",
  "America/Guayaquil",
  "America/La_Paz",
  "America/Lima",
  "America/Maceio",
  "America/Manaus",
  "America/Montevideo",
  "America/Noronha",
  "America/Porto_Velho",
  "America/Punta_Arenas",
  "America/Recife",
  "America/Rio_Branco",
  "America/Santarem",
  "America/Santiago",
  "America/Sao_Paulo",
  "Asia/Dili",
  "Asia/Jakarta",
  "Asia/Jayapura",
  "Asia/Makassar",
  "Atlantic/South_Georgia",
  "Atlantic/St_Helena",
  "Atlantic/Stanley",
  "Indian/Antananarivo",
  "Indian/Chagos",
  "Indian/Christmas",
  "Indian/Cocos",
  "Indian/Comoro",
  "Indian/Kerguelen",
  "Indian/Mauritius",
  "Indian/Mayotte",
  "Indian/Reunion",
  "Pacific/Apia",
  "Pacific/Auckland",
  "Pacific/Chatham",
  "Pacific/Easter",
  "Pacific/Efate",
  "Pacific/Fiji",
  "Pacific/Guadalcanal",
  "Pacific/Noumea",
  "Pacific/Norfolk",
  "Pacific/Pago_Pago",
  "Pacific/Port_Moresby",
  "Pacific/Rarotonga",
  "Pacific/Tahiti",
  "Pacific/Tongatapu",
]);
const NORTH_PREFIXES = [
  "Africa/",
  "America/",
  "Arctic/",
  "Asia/",
  "Atlantic/",
  "Canada/",
  "Europe/",
  "Mexico/",
  "US/",
];
const NORTH_ZONES = new Set([
  "Indian/Maldives",
  "Pacific/Guam",
  "Pacific/Honolulu",
  "Pacific/Kwajalein",
  "Pacific/Majuro",
  "Pacific/Palau",
  "Pacific/Saipan",
]);

export function hemisphereFromTimeZone(timeZone: string | undefined): MomentHemisphere | undefined {
  if (!timeZone) return undefined;
  if (SOUTH_ZONES.has(timeZone) || SOUTH_PREFIXES.some((prefix) => timeZone.startsWith(prefix))) {
    return "south";
  }
  if (NORTH_ZONES.has(timeZone) || NORTH_PREFIXES.some((prefix) => timeZone.startsWith(prefix))) {
    return "north";
  }
  return undefined;
}

/** The viewer's IANA time zone, or `undefined` when `Intl` cannot tell. */
export function viewerTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The viewer's hemisphere from their time zone, or `undefined` when unknown. */
export function viewerHemisphere(): MomentHemisphere | undefined {
  return hemisphereFromTimeZone(viewerTimeZone());
}
