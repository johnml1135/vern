import { parse } from "@vern/fwmd";
import { AnalysisCard, GuideView, sampleAnalysis, sampleGuide } from "@vern/ui";
import { createRoot } from "react-dom/client";
import "./harness-theme.css";

const tableStyles = { header: "GDR Table Header", row: "GDR Table Row" };
const page = new URLSearchParams(window.location.search).get("page");

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    page === "guide" ? (
      <GuideView document={parse(sampleGuide, { tableStyles })} />
    ) : (
      <AnalysisCard analysis={sampleAnalysis} />
    ),
  );
}
