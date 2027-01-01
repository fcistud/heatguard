import type { Country } from "../types";

/** The number to call for an ambulance. */
export const AMBULANCE: Record<Country, string | null> = {
  AE: "998", SA: "997", QA: "999", KW: "112", OM: "9999", BH: "999", SG: "995", ZZ: null,
};
