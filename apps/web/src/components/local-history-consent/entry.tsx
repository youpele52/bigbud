import { createRoot } from "react-dom/client";
import { LocalHistoryConsentDialog } from "./LocalHistoryConsentDialog";
import "../../index.css";
import "./window.css";

const decisionUrls = {
  accept: "https://local-history.invalid/allow",
  cancel: "https://local-history.invalid/cancel",
} as const;

function applyTheme() {
  const theme = new URLSearchParams(window.location.search).get("theme");
  document.documentElement.classList.toggle("dark", theme === "dark");
}

applyTheme();
createRoot(document.getElementById("root")!).render(
  <LocalHistoryConsentDialog
    onDecision={(accepted) => {
      window.location.assign(accepted ? decisionUrls.accept : decisionUrls.cancel);
    }}
  />,
);
