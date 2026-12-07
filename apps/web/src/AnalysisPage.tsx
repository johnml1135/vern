import { AnalysisPanel, type PanelState } from "@vern/ui";
import {
  arabicEntries,
  arabicState,
  sampleEntries,
  sampleState,
  sampleWords,
  selectionState,
} from "@vern/ui/sample";
import { useState } from "react";

const entries = [...sampleEntries, ...arabicEntries];
const loadEntry = async (id: string) => entries.find((e) => e.id === id);

const choices: { label: string; state: PanelState }[] = [
  ...sampleWords.map((analysis) => ({
    label: analysis.word,
    state: { ...sampleState, analysis },
  })),
  { label: "selection", state: selectionState },
  { label: "arabic (rtl)", state: arabicState },
];

/** `?page=analysis`: the analysis panel on real-shaped sample data, one button per case. */
export function AnalysisPage() {
  const [i, setI] = useState(0);
  const choice = choices[i] ?? choices[0];
  if (!choice) return null;
  return (
    <div style={{ maxWidth: 560 }}>
      <nav aria-label="Samples" style={{ display: "flex", gap: 8, flexWrap: "wrap", padding: 8 }}>
        {choices.map((c, n) => (
          <button key={c.label} type="button" aria-pressed={n === i} onClick={() => setI(n)}>
            {c.label}
          </button>
        ))}
      </nav>
      <AnalysisPanel
        state={choice.state}
        loadEntry={loadEntry}
        onShowWord={(word) => {
          const n = choices.findIndex((c) => c.label === word);
          if (n >= 0) setI(n);
        }}
      />
    </div>
  );
}
