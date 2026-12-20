export const POLAR_PRODUCT_ID = "bdc6c297-79e1-45de-b3a6-85689a604468";
export const DEFAULT_POLAR_PRO_CHECKOUT_URL =
  "https://buy.polar.sh/polar_cl_mJ5YtqOeCwqaTJnhyWhUU8ytjw4eSZmUc1Yil2IARYc";
const organization_id = "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab";
const benefit_id = "faee8b7a-3191-4bc0-bd26-061991dc0921";

export async function validatePolarLicense(key: string): Promise<{ customer: string; expires: number | null } | "invalid" | "unavailable"> {
  try {
    const response = await fetch("https://api.polar.sh/v1/customer-portal/license-keys/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, organization_id, benefit_id }),
      signal: AbortSignal.timeout(10000),
      redirect: "manual",
    });
    if (!response.ok) {
      return [400, 403, 404, 422].includes(response.status) ? "invalid" : "unavailable";
    }
    const license = await response.json<Record<string, unknown>>();
    if (license.status !== "granted" || license.organization_id !== organization_id ||
        license.benefit_id !== benefit_id) return "invalid";
    if (license.expires_at != null && !(Date.parse(String(license.expires_at)) > Date.now())) return "invalid";
    if (typeof license.customer_id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(license.customer_id)) return "invalid";
    return { customer: license.customer_id, expires: license.expires_at == null ? null : Date.parse(String(license.expires_at)) };
  } catch {
    return "unavailable";
  }
}
