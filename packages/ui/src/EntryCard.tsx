import type { Entry, Sense, WsInfo } from "@vern/fieldworks/types";
import { useState } from "react";
import "./primitives/theme.css";
import "./EntryCard.css";
import { piecesOf } from "./multistr.ts";
import { Badge, Button } from "./primitives/index.tsx";
import { WsText, wsOf } from "./ws-text.tsx";

/** What the parse chose, so the card can mark it. */
export interface EntryMatch {
  senseId?: string;
  msaId?: string;
  /** The allomorph the parse matched. */
  formId?: string;
}

export interface EntryCardProps {
  entry: Entry;
  ws: readonly WsInfo[];
  match?: EntryMatch;
  /** A `silfw:` link to the entry; the copy button is hidden without one. */
  link?: string;
  /** Copies the link; may reject, which the card reports. */
  onCopyLink?: (link: string) => void | Promise<void>;
}

/**
 * FieldWorks link to a lexicon entry, in the form FieldWorks writes (FwLinkArgs.ToString: the whole
 * `database=..&tool=..&guid=..&tag=` query percent-encoded, `silfw://localhost/link?...`) and fwmd writes
 * (`silfwUrl`, packages/fwmd/src/write.ts). The project name is the database.
 */
export function silfwLink(project: string, guid: string): string {
  const q = `database=${project}&tool=lexiconEdit&guid=${guid}&tag=`;
  return `silfw://localhost/link?${pct(q)}`;
}

/** `encodeURIComponent` with lowercase hex and `~` and `'` encoded too, as .NET's `HttpUtility.UrlEncode` writes. */
function pct(s: string): string {
  return encodeURIComponent(s)
    .replace(/[~']/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`)
    .replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
}

function chosenSenses(senses: Sense[], match: EntryMatch | undefined): Set<string> {
  const byId = match?.senseId ? senses.filter((s) => s.id === match.senseId) : [];
  if (byId.length > 0) return new Set(byId.map((s) => s.id));
  const byMsa = match?.msaId ? senses.filter((s) => s.msaId === match.msaId) : [];
  return new Set(byMsa.map((s) => s.id));
}

/** A lexicon entry, read only. Rows with nothing in them are left out. */
export function EntryCard({ entry, ws, match, link, onCopyLink }: EntryCardProps) {
  const analysisWs = ws.filter((w) => w.kind === "analysis");
  const [aws, setAws] = useState<string | undefined>();
  const chosen = chosenSenses(entry.senses, match);
  const text = (ms: Parameters<typeof piecesOf>[0], kind: "vern" | "analysis") =>
    piecesOf(ms, ws, kind, aws);
  const render = (ms: Parameters<typeof piecesOf>[0], kind: "vern" | "analysis") =>
    text(ms, kind).map((p) => (
      <WsText key={p.ws} ws={wsOf(ws, p.ws)} id={p.ws}>
        {p.text}
      </WsText>
    ));
  const [copyFailed, setCopyFailed] = useState(false);
  const copy = () => {
    if (!link) return;
    setCopyFailed(false);
    const fail = () => setCopyFailed(true);
    try {
      const done = onCopyLink ? onCopyLink(link) : navigator.clipboard?.writeText(link);
      void Promise.resolve(done).catch(fail);
    } catch {
      fail();
    }
  };
  const morphType = text(entry.morphType, "analysis");

  return (
    <section
      className="vern-entry"
      aria-label={`Entry ${text(entry.headword, "vern")[0]?.text ?? ""}`}
    >
      <header className="vern-entry-head">
        <h3 className="vern-entry-headword">{render(entry.headword, "vern")}</h3>
        {morphType.length > 0 ? (
          <Badge title="Morph type">{morphType.map((p) => p.text).join(" ")}</Badge>
        ) : null}
        {analysisWs.length > 1 ? (
          <select
            className="vern-entry-ws"
            aria-label="Analysis language"
            value={aws ?? analysisWs.find((w) => w.isDefault)?.id ?? analysisWs[0]?.id}
            onChange={(e) => setAws(e.target.value)}
          >
            {analysisWs.map((w) => (
              <option key={w.id} value={w.id}>
                {w.id}
              </option>
            ))}
          </select>
        ) : null}
        {link ? (
          <span className="vern-entry-copy">
            <Button variant="secondary" icon="copy" onClick={copy}>
              Copy silfw link
            </Button>
          </span>
        ) : null}
      </header>
      {copyFailed ? <p role="alert">Could not copy the link.</p> : null}
      {entry.senses.length > 0 ? (
        <ol className="vern-entry-senses" aria-label="Senses">
          {entry.senses.map((s) => {
            const pos = text(s.posAbbr, "analysis")[0]?.text;
            const defn = text(s.definition, "analysis");
            return (
              <li key={s.id} className="vern-entry-sense" data-chosen={chosen.has(s.id)}>
                <span className="vern-entry-gloss">{render(s.gloss, "analysis")}</span>
                {pos ? (
                  <Badge title={text(s.posName, "analysis")[0]?.text ?? "Part of speech"}>
                    {pos}
                  </Badge>
                ) : null}
                {defn.length > 0 ? (
                  <p className="vern-entry-def">{render(s.definition, "analysis")}</p>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {entry.allomorphs.length > 0 ? (
        <ul className="vern-entry-allos" aria-label="Allomorphs">
          {entry.allomorphs.map((a) => {
            const forms = text(a.form, "vern");
            const pre = a.markers?.prefix ?? "";
            const post = a.markers?.postfix ?? "";
            return (
              <li key={a.id} className="vern-entry-allo" data-matched={a.id === match?.formId}>
                {forms.map((p) => (
                  <WsText key={p.ws} ws={wsOf(ws, p.ws)} id={p.ws}>
                    {`${pre}${p.text}${post}`}
                  </WsText>
                ))}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
