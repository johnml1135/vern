import { AnalysisCard, sampleAnalysis } from "@vern/ui";
import { createRoot } from "react-dom/client";
import "./harness-theme.css";

const root = document.getElementById("root");
if (root) createRoot(root).render(<AnalysisCard analysis={sampleAnalysis} />);
