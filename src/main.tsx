import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./App.css";
import { installTheme } from "./design/theme";
import { loadEngine } from "./engine";
import { App } from "./App";
import { door } from "./login";

// Colours first, so the first frame is already in the right theme.
installTheme();

const root = createRoot(document.getElementById("root")!);
// A server of one's own may ask for its key first. Nothing is loaded from it before.
async function start() {
  if (!(await door()).ok) return (await import("./pages/SignIn")).SignIn;
  await loadEngine();
  return App;
}

start().then(
  (First) =>
    root.render(
      <StrictMode>
        <First />
      </StrictMode>
    ),
  () => root.render(<p style={{ padding: 24 }}>Chartaurus could not load all of its files. Please start it again.</p>)
);
