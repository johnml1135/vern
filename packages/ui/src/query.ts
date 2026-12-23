// The entries a query names, apart from the text around them: the view shows them as chips, and the host drops them
// when another project is picked.

const ENTRY_PREFIX = /^entry:([^:\s]+)$/;
const RESTRICTED_ENTRY_PREFIX = /^entry:([^:\s]+):([^:\s]+)$/;
const MSA_PREFIX = /^msa:(\S+)$/;

export interface QueryChipRef {
  token: string;
  lookupId: string;
}

/** The query's entry and MSA tokens (`chips`), and the rest of it (`free`). */
export function splitQuery(query: string): { chips: QueryChipRef[]; free: string } {
  const parts = query.split("|").map((x) => x.trim());
  const chips: QueryChipRef[] = [];
  const free: string[] = [];
  for (const p of parts) {
    const plain = ENTRY_PREFIX.exec(p);
    if (plain?.[1]) {
      chips.push({ token: p, lookupId: plain[1] });
    } else if (RESTRICTED_ENTRY_PREFIX.test(p) || MSA_PREFIX.test(p)) {
      chips.push({ token: p, lookupId: p });
    } else if (p !== "") {
      free.push(p);
    }
  }
  return { chips, free: free.join(" | ") };
}
