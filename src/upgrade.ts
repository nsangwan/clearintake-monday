import { CLEARINTAKE_BASE_URL } from "./ui/marketplace";

export const FREE_MCP_MONTHLY_CHECK_LIMIT = 25;

export function buildUpgrade(origin: string) {
  return {
    pricingUrl: `${origin}/pricing`,
    free: { monthlyAiTokens: 150000, identifierChecks: FREE_MCP_MONTHLY_CHECK_LIMIT, templates: 3 },
    pro: { name: "Standalone Firm Pro", price: "$49/mo", priceUsdMonthly: 49,
      monthlyAiTokens: 1500000, checkoutUrl: `${origin}/checkout/pro` },
    firmPro: { checkoutUrl: `${origin}/checkout/firm-pro` },
    wiseB2b: { invoiceUrl: `${origin}/?wise=1`, intakeUrl: `${origin}/api/v1/lead` },
    activation: "Activate your CINT- license in your standalone workspace after checkout.",
  };
}

export const hostedUpgrade = buildUpgrade(CLEARINTAKE_BASE_URL);
export const repairLinks = {
  proPlan: `ClearIntake ${hostedUpgrade.pro.name} (${hostedUpgrade.pro.price})`,
  checkoutUrl: hostedUpgrade.pro.checkoutUrl,
  wiseB2bInvoiceUrl: hostedUpgrade.wiseB2b.invoiceUrl,
};
