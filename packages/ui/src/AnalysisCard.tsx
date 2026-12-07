import type { WordAnalysis } from "@vern/engine";
import "./primitives/theme.css";
import "./AnalysisCard.css";
import { Badge } from "./primitives/index.tsx";

/** Placeholder card: word, then each reading as morphemes with glosses. */
export function AnalysisCard({ analysis }: { analysis: WordAnalysis }) {
  return (
    <section className="vern-analysis-card" aria-label={`Analysis of ${analysis.word}`}>
      <h2>{analysis.word}</h2>
      {analysis.readings.length === 0 ? (
        <p className="vern-no-readings">No analysis</p>
      ) : (
        analysis.readings.map((reading, r) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: readings have no stable id yet
          <ol className="vern-morphemes" key={r} aria-label={`Reading ${r + 1}`}>
            {reading.morphs.map((m, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a form can repeat within a word
              <li className="vern-morpheme" key={i} data-guessed={m.guessed}>
                <span className="vern-morpheme-form">{m.form}</span>
                <span className="vern-morpheme-gloss">{m.gloss}</span>
                <Badge title={m.inflectionType}>{m.category}</Badge>
              </li>
            ))}
          </ol>
        ))
      )}
    </section>
  );
}
