import type { BusinessProfile } from "./types";

export const brand = {
  name: "Break Perfect Billiards and Bar",
  address: "Unit No. 103, Plot No. 3, G3s Garg Trade Centre, Sector-11, Rohini",
  website: "www.breakperfectbilliardsandbar.com",
  contacts: {
    Support: "Support@BreakPerfectBilliardsandBar.com",
    Reservations: "Reservations@BreakPerfectBilliardsandBar.com",
    Information: "Info@BreakPerfectBilliardsandBar.com"
  }
};

export function isBreakPerfect(name: string) {
  return /^break\s*perfect(?: gaming lounge| billiards (?:and|&) bar)?$/i.test(name.trim().replace(/\s+/g, " "));
}

// Resolve old venue defaults for display only. Never mutate synced records or saved print jobs.
export function displayProfile(profile: BusinessProfile): BusinessProfile {
  if (!isBreakPerfect(profile.name)) return profile;
  const currentPhone = (phone = "") =>
    /^(?:91)?(?:7011287542|9354898048)$/.test(phone.replace(/\D/g, "")) ? "" : phone;
  return {
    ...profile,
    name: brand.name,
    logoText: /^(BP|Break\s*Perfect(?: Gaming Lounge)?)$/i.test(profile.logoText) ? "Break Perfect" : profile.logoText,
    address: !profile.address.trim() || /^H2\/17\b/i.test(profile.address.trim()) ? brand.address : profile.address,
    primaryPhone: currentPhone(profile.primaryPhone),
    secondaryPhone: currentPhone(profile.secondaryPhone) || undefined,
    receiptFooter: profile.receiptFooter.replace(/break\s*perfect gaming lounge/gi, brand.name)
  };
}
