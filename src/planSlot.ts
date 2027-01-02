// The only part of the plans that is there from the start: it loads the rest
// (planWatch.ts) once one is on. Most people never make one.

const anyOn = () => {
  try {
    return localStorage.getItem("pythia.roles.plans")?.includes('"on":true') ?? false;
  } catch {
    return false;
  }
};

/** Returns what ends it. */
export function startPlans(): () => void {
  let ended = false;
  let stop: (() => void) | null = null;
  const look = () => {
    if (!anyOn()) return;
    window.removeEventListener("pythia:plans", look);
    void import("./planWatch").then(
      (m) => {
        if (!ended) stop = m.watchPlans();
      },
      () => undefined,
    );
  };
  window.addEventListener("pythia:plans", look);
  look();
  return () => {
    ended = true;
    window.removeEventListener("pythia:plans", look);
    stop?.();
  };
}
