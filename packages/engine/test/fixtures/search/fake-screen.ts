import { readFileSync, writeFileSync } from "node:fs";

// Stands in for `pangloss screen <grammar> <words.tsv> --summary-out S --out R --query Q`.
// The <grammar> argument is a fixture JSON: {exitCode?, error?, rows, summary?}. Rows are replayed
// as sent; the script also records its argv and the query file beside the rows so tests can read them.
const args = process.argv.slice(2);
const [cmd, fixturePath, wordsPath] = args;
const flag = (name: string) => args[args.indexOf(name) + 1] as string;
const fx = JSON.parse(readFileSync(fixturePath as string, "utf8"));
writeFileSync(
  `${flag("--out")}.argv.json`,
  JSON.stringify({ args, words: readFileSync(wordsPath as string, "utf8"), cmd }),
);
writeFileSync(`${flag("--out")}.query.json`, readFileSync(flag("--query"), "utf8"));
if (fx.hang)
  setInterval(() => {}, 1000); // killed by the adapter's timeout or abort
else if (fx.signal) process.kill(process.pid, fx.signal);
else if (fx.stderr && fx.exitCode) {
  process.stderr.write(fx.stderr);
  process.exit(fx.exitCode);
} else if (fx.error) {
  writeFileSync(flag("--summary-out"), JSON.stringify(fx.error));
  process.exit(fx.exitCode ?? 1);
}
if (!fx.hang && !fx.signal)
  writeFileSync(
    flag("--out"),
    fx.rawRows ?? `${fx.rows.map((r: unknown) => JSON.stringify(r)).join("\n")}\n`,
  );
writeFileSync(flag("--summary-out"), JSON.stringify(fx.summary ?? {}));
