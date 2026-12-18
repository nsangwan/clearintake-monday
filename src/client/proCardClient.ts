import { bindUpgradeCtaTracking, type UpgradeCtaEventRoot } from "../proDeliverables";

let upgradeTrackingBound = false;

export function setupUpgradeCtaBeacon(): void {
  if (upgradeTrackingBound) return;
  upgradeTrackingBound = true;
  const targetRoot = (document.body ?? document) as unknown as UpgradeCtaEventRoot;
  bindUpgradeCtaTracking(targetRoot);
}
