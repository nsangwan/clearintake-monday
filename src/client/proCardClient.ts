import { emitUpgradeClickBeacon } from "../proDeliverables";

let upgradeTrackingBound = false;

export function setupUpgradeCtaBeacon(): void {
  if (upgradeTrackingBound) return;
  upgradeTrackingBound = true;

  const handleCtaActivation = (event: Event, target: EventTarget | null) => {
    if (!(target instanceof Element)) return;
    const cta = target.closest<HTMLElement>("[data-upgrade-cta]");
    if (!cta) return;
    // Prevent beacon.js from sending a duplicate upgrade_click event with href context
    event.stopImmediatePropagation();
    const context = cta.dataset.upgradeCta || "post-verify-result";
    emitUpgradeClickBeacon(window.location.pathname, context);
  };

  document.addEventListener("click", (event) => {
    handleCtaActivation(event, event.target);
  });

  document.addEventListener("auxclick", (event) => {
    if (event instanceof MouseEvent && event.button === 1) {
      handleCtaActivation(event, event.target);
    }
  });
}
