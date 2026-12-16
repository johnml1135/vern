import { createRoot } from "react-dom/client";
import { AnalysisPage } from "./AnalysisPage.tsx";
import "./harness-theme.css";

const root = document.getElementById("root");
if (root) createRoot(root).render(<AnalysisPage />);
