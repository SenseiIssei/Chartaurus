import { isTauri } from "./engine/client";

/** A notification of the device (the desktop app puts its own in the same place); some phones only allow installed apps to show one. */
export function tellDevice(title: string, body: string, tag: string): void {
  try {
    // The desktop app may always notify, but its plugin says "denied" after every start on Windows.
    if (!isTauri() && Notification.permission !== "granted") return;
    const n = new Notification(title, { body, tag });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Its page still shows it.
  }
}
