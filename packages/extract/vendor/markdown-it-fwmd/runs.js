// markdown-it-fwmd/runs (+ fwmdSyntax, matchWritingSystem) of johnml1135/Fieldworks-Markdown at b22bdb99d8b2a2cfad73d4a0281b9c0d9f9cb40c. MIT; see LICENSE.
// Built by scripts/vendor-fwmd-runs.mjs. Do not edit.
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/markdown-it-bracketed-spans/index.js
var require_markdown_it_bracketed_spans = __commonJS({
  "node_modules/markdown-it-bracketed-spans/index.js"(exports, module) {
    "use strict";
    module.exports = function bracketed_spans_plugin(md) {
      function span(state) {
        var max = state.posMax;
        if (state.src.charCodeAt(state.pos) !== 91) {
          return false;
        }
        var labelStart = state.pos + 1;
        var labelEnd = state.md.helpers.parseLinkLabel(state, state.pos, false);
        if (labelEnd < 0) {
          return false;
        }
        var tokens = state.tokens;
        var tokens_len = state.tokens.length;
        if (tokens_len === 0 && state.level > 0 || tokens_len > 0 && (tokens[tokens_len - 1].nesting < 1 && tokens[tokens_len - 1].level !== state.level || tokens[tokens_len - 1].nesting > 0 && tokens[tokens_len - 1].level >= state.level)) {
          return false;
        }
        var pos = labelEnd + 1;
        if (pos < max && state.src.charCodeAt(pos) === 123) {
          state.pos = labelStart;
          state.posMax = labelEnd;
          state.push("span_open", "span", 1);
          state.md.inline.tokenize(state);
          state.push("span_close", "span", -1);
          state.pos = pos;
          state.posMax = max;
          return true;
        } else {
          return false;
        }
      }
      ;
      md.inline.ruler.push("bracketed-spans", span);
    };
  }
});

// src/runs.ts
import MarkdownIt2 from "markdown-it";

// src/plugin.ts
var import_markdown_it_bracketed_spans = __toESM(require_markdown_it_bracketed_spans());

// src/yaml.ts
var stripBom = (src) => src.charCodeAt(0) === 65279 ? src.slice(1) : src;
function stripComment(line) {
  let quote = "";
  let prev = "";
  let flow = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const spaced = i > 0 && /[ \t]/.test(line[i - 1]);
    if (quote) {
      if (quote === '"' && c === "\\") i++;
      else if (c === quote) {
        if (quote === "'" && line[i + 1] === "'") i++;
        else quote = "";
      }
    } else if (c === "#" && (i === 0 || spaced)) {
      return line.slice(0, i).trimEnd();
    } else if ((c === "!" || c === "&") && (prev === "" || prev === ":" || flow && /[{,[]/.test(prev))) {
      while (i + 1 < line.length && !/[ \t]/.test(line[i + 1])) i++;
      continue;
    } else if ((c === '"' || c === "'") && (prev === "" || prev === ":" && (flow || spaced) || flow && /[{,[]/.test(prev))) {
      quote = c;
    } else if ((c === "{" || c === "[") && (prev === "" || prev === ":")) {
      flow = true;
    }
    if (!/\s/.test(c)) prev = c;
  }
  return line;
}
function unquote(v) {
  v = v.trim().replace(/^(?:[!&]\S*(?:\s+|$))+/, "");
  if (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1);
  }
  return v;
}
function flowMap(v) {
  const out = {};
  const inner = v.trim().slice(1, -1);
  for (const part of inner.split(",")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    out[unquote(part.slice(0, i))] = unquote(part.slice(i + 1));
  }
  return out;
}
function parseYaml(text) {
  const root = {};
  const stack = [{ indent: -1, map: root }];
  for (const source of text.split(/\r?\n/)) {
    const raw = stripComment(source);
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    const m = /^([^:]+?):(?:\s+(.*))?$/.exec(raw.trim());
    if (!m) continue;
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].map;
    const key = unquote(m[1]);
    const val = m[2] === void 0 ? "" : m[2];
    if (val === "") {
      const child = {};
      parent[key] = child;
      stack.push({ indent, map: child });
    } else if (val.trim().startsWith("{")) {
      parent[key] = flowMap(val);
    } else {
      parent[key] = unquote(val);
    }
  }
  return root;
}
function splitFrontMatter(src) {
  src = stripBom(src);
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { meta: null, body: src, lines: 0 };
  return { meta: parseYaml(m[1]), body: src.slice(m[0].length), lines: m[0].split("\n").length - 1 };
}

// src/gloss-tiers.ts
var KNOWN = /* @__PURE__ */ new Set(["tx", "mb", "lc", "ge", "ps", "wg", "wc", "ap", "wa", "am", "ms", "sn", "ft", "lt", "nt"]);
var SINGLE = /* @__PURE__ */ new Set(["tx", "mb", "lc", "ge", "ps", "wg", "wc", "ap", "wa", "am", "ms", "sn"]);
var NO_LANG = /* @__PURE__ */ new Set(["ap", "wa", "am", "ms", "sn"]);
var GUID_TIERS = /* @__PURE__ */ new Set(["wa", "am", "ms", "sn"]);
var APPROVAL = /* @__PURE__ */ new Set(["approved", "unapproved", "parser", "none", "*"]);
var GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
var VERNACULAR = /* @__PURE__ */ new Set(["tx", "mb", "lc"]);
function validTag(tag) {
  return /^(?:[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*|[xX](?:-[A-Za-z0-9]{1,8})+)$/.test(tag);
}
function readGlossTiers(text, defaults = {}, fenceLine = 0, diag) {
  const tiers = [];
  const seen = /* @__PURE__ */ new Set();
  let ok = true;
  let firstError;
  const err = (code, line, msg, where) => diag?.report("error", code, line, msg, where);
  const failLine = (reason, code, line, message, where) => {
    err(code, line, message, where);
    ok = false;
    if (!firstError) firstError = { ok: false, reason, code, message, line, where };
  };
  text.split(/\r?\n/).forEach((raw, idx) => {
    const lineno = fenceLine + idx + 1;
    if (!/\S/.test(raw)) return;
    const first = /\S+/.exec(raw);
    const firstTok = { raw, start: first.index, end: first.index + first[0].length };
    const m = /^\\([A-Za-z]{2})(.*)$/.exec(raw);
    if (!m) {
      failLine("bad-line", "fwmd.gloss.bad-line", lineno, "a gloss line must start with a tier marker such as \\tx-seh", firstTok);
      return;
    }
    const mk = m[1];
    let tag = null;
    let body = null;
    const t = /^-(\S*)\s+(.*)$/.exec(m[2]);
    if (t) {
      tag = t[1];
      body = t[2];
    } else {
      const b = /^\s+(.*)$/.exec(m[2]);
      if (b) body = b[1];
      else if (m[2] === "") body = "";
    }
    if (body === null) {
      failLine("bad-line", "fwmd.gloss.bad-line", lineno, "malformed tier marker", firstTok);
      return;
    }
    if (!KNOWN.has(mk)) {
      failLine("unknown-tier", "fwmd.gloss.unknown-tier", lineno, "unknown tier marker \\" + mk, { raw, start: 0, end: 3 });
      return;
    }
    if (NO_LANG.has(mk) && tag !== null) {
      failLine("bad-line", "fwmd.gloss.bad-line", lineno, `\\${mk} takes no language suffix`, firstTok);
      return;
    }
    if (GUID_TIERS.has(mk)) {
      const tokRe = /\S+/g;
      tokRe.lastIndex = 3;
      for (let tm = tokRe.exec(raw); tm; tm = tokRe.exec(raw)) {
        if (tm[0] !== "*" && !GUID.test(tm[0])) {
          failLine(
            "bad-guid",
            "fwmd.gloss.bad-guid",
            lineno,
            `\\${mk}: not a GUID or *: ` + tm[0],
            { raw, start: tm.index, end: tm.index + tm[0].length }
          );
        }
      }
    } else if (mk === "ap") {
      const tokRe = /\S+/g;
      tokRe.lastIndex = 3;
      for (let tm = tokRe.exec(raw); tm; tm = tokRe.exec(raw)) {
        if (!APPROVAL.has(tm[0])) {
          failLine(
            "bad-approval",
            "fwmd.gloss.bad-approval",
            lineno,
            "\\ap: not approved, unapproved, parser, none or *: " + tm[0],
            { raw, start: tm.index, end: tm.index + tm[0].length }
          );
        }
      }
    }
    const kind = VERNACULAR.has(mk) ? "vernacular" : "analysis";
    const dflt = defaults[kind];
    let invalid = false;
    const markerTok = { raw, start: 0, end: tag !== null ? 4 + tag.length : 3 };
    const tagTok = { raw, start: tag === "" ? 3 : 4, end: Math.max(4 + (tag || "").length, 4) };
    if (tag !== null && !validTag(tag)) {
      err("fwmd.lang.invalid-tag", lineno, "not a BCP 47 tag: " + tag, tagTok);
      invalid = true;
    } else if (tag !== null) {
      diag?.declared(tag, lineno, tagTok);
    } else if (!NO_LANG.has(mk) && !dflt) {
      err(
        "fwmd.gloss.missing-lang",
        lineno,
        `tier \\${mk} has no language suffix and the front matter has no ${kind}:`,
        { raw, start: 0, end: 3 }
      );
    }
    const key = SINGLE.has(mk) ? mk : mk + "-" + (tag ?? dflt ?? "").toLowerCase();
    if (seen.has(key)) {
      failLine("duplicate-tier", "fwmd.gloss.duplicate-tier", lineno, `tier \\${mk} appears twice`, markerTok);
    }
    seen.add(key);
    const textStart = raw.length - body.length;
    tiers.push({ marker: mk, tag, invalid, text: body.replace(/\s+$/, ""), line: lineno, where: markerTok, textStart });
  });
  return { tiers, error: ok ? void 0 : firstError };
}

// src/gloss.ts
var isSep = (c) => c === "-" || c === "=";
function morphsOfToken(tok) {
  const out = [];
  const n = tok.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSep(tok[i])) i++;
    if (i >= n) break;
    const s = i;
    while (i < n && !isSep(tok[i])) i++;
    const e = i - 1;
    const from = s === 1 && isSep(tok[0]) ? 0 : s;
    const to = e < n - 1 && isSep(tok[e + 1]) ? e + 1 : e;
    out.push(tok.slice(from, to + 1));
  }
  if (out.length === 0 && n > 0) out.push(tok);
  return out;
}
function wordsOfLine(text) {
  const words = [];
  let cur = null;
  let prevJoin = false;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    const startsJoin = isSep(tok[0]);
    if (cur && !(prevJoin || startsJoin)) {
      words.push(cur);
      cur = null;
    }
    cur = cur || [];
    cur.push(...morphsOfToken(tok));
    prevJoin = isSep(tok[tok.length - 1]);
  }
  if (cur) words.push(cur);
  return words;
}
function parseGlossDetailed(text, defaults = {}, fenceLine = 0, diag) {
  const { tiers, error } = readGlossTiers(text, defaults, fenceLine, diag);
  return error || alignGloss(tiers.map(({ textStart, ...tier }) => tier), fenceLine, diag);
}
function alignGloss(tiers, fenceLine, diag) {
  const err = (code, line, msg, where) => diag?.report("error", code, line, msg, where);
  const by = {};
  for (const t of tiers) if (SINGLE.has(t.marker)) by[t.marker] = t;
  const fail = (reason, code, line, message, where) => {
    err(code, line, message, where);
    return { ok: false, reason, code, message, line, where };
  };
  if (!by.tx) {
    return fail("missing-tx", "fwmd.gloss.missing-tx", fenceLine, "a gloss needs a \\tx tier", { fence: true });
  }
  if (!by.mb !== !by.ge) {
    const t = by.mb || by.ge;
    return fail("missing-tier", "fwmd.gloss.missing-tier", t.line, "\\mb and \\ge go together", t.where);
  }
  const g = { tiers, txwords: by.tx.text.split(/\s+/).filter(Boolean) };
  if (by.ps && !by.mb) {
    return fail("missing-tier", "fwmd.gloss.missing-tier", by.ps.line, "\\ps needs \\mb and \\ge: it aligns to the morphemes", by.ps.where);
  }
  if (by.sn && !by.mb) {
    return fail("missing-tier", "fwmd.gloss.missing-tier", by.sn.line, "\\sn needs \\mb and \\ge: it aligns to the morphemes", by.sn.where);
  }
  for (const mk of ["lc", "am", "ms"]) {
    if (by[mk] && !by.mb) {
      return fail(
        "missing-tier",
        "fwmd.gloss.missing-tier",
        by[mk].line,
        `\\${mk} needs \\mb and \\ge: it aligns to the morphemes`,
        by[mk].where
      );
    }
  }
  if (by.mb) {
    g.mbwords = wordsOfLine(by.mb.text);
    g.gewords = wordsOfLine(by.ge.text);
    if (by.ps) g.pswords = wordsOfLine(by.ps.text);
    const mismatch = (tier, name, words) => {
      if (words.length !== g.mbwords.length) {
        return fail(
          "misaligned",
          "fwmd.gloss.misaligned",
          tier.line,
          `${name} has ${words.length} words, \\mb has ${g.mbwords.length}`,
          tier.where
        );
      }
      for (let i = 0; i < words.length; i++) {
        if (words[i].length !== g.mbwords[i].length) {
          return fail(
            "misaligned",
            "fwmd.gloss.misaligned",
            tier.line,
            `word ${i + 1}: ${name} has ${words[i].length} morphemes, \\mb has ${g.mbwords[i].length}`,
            tier.where
          );
        }
      }
      return null;
    };
    if (g.mbwords.length !== g.txwords.length) {
      return fail(
        "misaligned",
        "fwmd.gloss.misaligned",
        by.mb.line,
        `\\mb has ${g.mbwords.length} words, \\tx has ${g.txwords.length}`,
        by.mb.where
      );
    }
    const geErr = mismatch(by.ge, "\\ge", g.gewords);
    if (geErr) return geErr;
    const nmorph = g.mbwords.reduce((n, w) => n + w.length, 0);
    if (by.sn) {
      g.snmorphs = by.sn.text.split(/\s+/).filter(Boolean);
      if (g.snmorphs.length !== nmorph) {
        return fail(
          "misaligned",
          "fwmd.gloss.misaligned",
          by.sn.line,
          `\\sn has ${g.snmorphs.length} senses, \\mb has ${nmorph} morphemes`,
          by.sn.where
        );
      }
    }
    if (g.pswords) {
      const psErr = mismatch(by.ps, "\\ps", g.pswords);
      if (psErr) return psErr;
    }
    const flatMorphs = [
      ["lc", "lcmorphs", "entries"],
      ["am", "ammorphs", "allomorphs"],
      ["ms", "msmorphs", "MSAs"]
    ];
    for (const [mk, field, noun] of flatMorphs) {
      if (by[mk]) {
        const toks = by[mk].text.split(/\s+/).filter(Boolean);
        g[field] = toks;
        if (toks.length !== nmorph) {
          return fail(
            "misaligned",
            "fwmd.gloss.misaligned",
            by[mk].line,
            `\\${mk} has ${toks.length} ${noun}, \\mb has ${nmorph} morphemes`,
            by[mk].where
          );
        }
      }
    }
  }
  const wordTiers = [
    ["wg", "wgwords", "words"],
    ["wc", "wcwords", "words"],
    ["ap", "apwords", "words"],
    ["wa", "wawords", "analyses"]
  ];
  for (const [mk, field, noun] of wordTiers) {
    if (by[mk]) {
      const toks = by[mk].text.split(/\s+/).filter(Boolean);
      g[field] = toks;
      if (toks.length !== g.txwords.length) {
        return fail(
          "misaligned",
          "fwmd.gloss.misaligned",
          by[mk].line,
          `\\${mk} has ${toks.length} ${noun}, \\tx has ${g.txwords.length}`,
          by[mk].where
        );
      }
    }
  }
  return { ok: true, gloss: g };
}
function parseGloss(text, defaults = {}, fenceLine = 0, diag) {
  const res = parseGlossDetailed(text, defaults, fenceLine, diag);
  return res.ok ? res.gloss : null;
}

// src/likely-script.ts
var LIKELY_SCRIPT_DATA = {
  Aghb: "xag",
  Ahom: "aho",
  Arab: "aao abh abv acm acq acw acx adf aeb aec aee aeq afb aib aiq ajp ajt apc apd ar ara arb arq ars ary arz ask atn auj auz avd avl ayh ayl ayn ayp az-IQ az-IR azb aze-IQ aze-IR azj-IQ azj-IR bal bcc bdz bej bft bgn bgp bhe bhm bjm bqi brh brk bsh bsk chg cja ckb clh dcc def deh dgl dmk dml drw esh fa fas fay faz fia fub gbz ggg gha ghr gig gjk gju glh glk grr gwc gwf gwt gzi ha-CM ha-SD hac hau-CM hau-SD haz hkh hnd hno hoh hrz hss isk jad jat jbn jdg jnd jog kas kaz-AF kaz-CN kaz-IR kaz-MN kbu kby kcy kfm khw kir-CN kk-AF kk-CN kk-IR kk-MN klj kmr-IQ kmr-IR kmr-LB kmz ks ktl ku-IQ ku-IR ku-LB kur-IQ kur-IR kur-LB kvx kxp ky-CN lah lki lrc lrk lrl lsa lss luv luz mby mde mey mfa mfi mhj mki mnj ms-CC msa-CC mve mvy mzb mzn nli nlm ntz nyq odk omy oru ota pa-PK pan-PK pbt pbu pes phl phr phv plk pmu pnb prc prd prn prs prx ps psh psi pst pus qxq rdb rmt sbn scl sd sdb sdf sdg sdh sds sgl sgr sgy shd shm shu shv siy siz skr slq smy snd sqo sqr sqt srh srz ssh ssi sts swb tg-PK tgk-PK tjo tks tnf tov tra trm trw ug uig ur urd ush uz-AF uzb-AF uzn-AF uzs vaf vgr vmh wbk wne wni wrd wsv xhe xka xkc xkj xkp xvi ydg zba zdj zsm-CC zum",
  Armi: "arc",
  Armn: "axm hy hye hyw rmi xcl",
  Avst: "ae ave",
  Bali: "kaw",
  Bamu: "bax",
  Batk: "btd btm",
  Beng: "aot as asm ben bn bpy cdz ctg der grt kdq mef mni oak rah rkt sdr syl unr unx",
  Blis: "zbl",
  Bopo: "hea hmj hmq",
  Brah: "kho pka pmh psu xtq",
  Cakm: "ccp tnv",
  Cans: "cr cre crj crk crl crm csw cwd ike iku iu nsk oj oji ojs",
  Cari: "xcr",
  Cham: "cjm",
  Cher: "chr",
  Chrs: "xco",
  Copt: "cop onw",
  Cprt: "ecy",
  Cyrl: "ab abk abq ady agx akv alr alt ani aqc atv av ava az-RU aze-RU azj-RU ba bak be bel bg bhh bph bua bul bxm bxr ce che chm chu chv cji ckt clw cnr crh cu cv dar ddo dlg dng drh enf enh eve evn gdo gin gld huz inh isv itl jct jdt kaa kap kaz kbd kca ket khk khv kim kir kjh kk kmr-AM kmr-AZ kmr-GE kmr-TM koi kom kpt kpv kpy krc krk ku-AM ku-AZ ku-GE ku-TM kum kur-AM kur-AZ kur-GE kur-TM kv kva ky lbe lez mdf mhr mk mkd mn mns mon mrj mtm mud myv ndf neg nio niv nog oaa oac omk orv os osd oss paq pnt-RU rsk ru rue rus rut sah sel sgh sia sjd sjt sr srp sty tab tat tg tgk tin tt tyv ude udi udm ug-KZ ug-MN ugh uig-KZ uig-MN uk ukr ulc uz-CN uzb-CN uzn-CN xal xas xdq xpm xrm xrn xss xwo yai ykg ykh ymt ynk yrk ysr yug yuu yux zkb zko zkz",
  Deva: "agi ahr anp anq anr aph asr awa bap bee bfb bfy bfz bgc bgd bgq bgw bha bhb bhd bhi bhj bho bht bhu bix biy bjj bmj bns bpx bra brd brx btv byh byw cdh cdj cdm cdn chx cih cls ctn daq dgo dhd dhi dhw doi drq dry dty duh dus dwz emg emu fmu gbk gbm gdx ggn ghe gno goj gok gom gra gvr gyo hi hif hin hlb hne hoc hoj hoy hut jee jml jnl jns jul kex kfb kfk kfp kfq kfr kfs kfu kfx kfy kgj khn kif kip kjl kjo kkt kle klr kmj knn kok kra kru ksz kte kwx kxl kyv kyw kzq lae lbf lbm lbr lhm lif lmh loy luu mag mai mar mgp mjl mjt mjz mkb mke mr mrd mrr mtr mup mut mwr nao ncd ne nep new nll nlx nmm noe noi npi nwx ola oon pch pci pgg phd phw pi pli plp ppa pum pwr raa rab raf raj rav rji rjs rnp rtw rwr sa san sck scp sd-IN sgj sjp skj snd-IN soi srx suz swv syw taj tcn tdb tdg tdh tge the thf thl thq thr ths thw tij tkb tkk tkt tmk tsf ttz unr-NP vah vas vav vay vjk vsn wbr wly wme wtm xnr xsr ybh ybi",
  Egyp: "egy",
  Elym: "xly",
  Ethi: "agj ahg alw am amh anu awn bcq bst byn dox drs gez gmv gof gru har hdy ior kqy ktb mdx mdy muz mvz mym sgw stv ti tig tir wal wle xan zwa",
  Geok: "oge",
  Geor: "bbl jge ka kat lzz-GE oav sva xmf",
  Gonm: "esg",
  Goth: "got",
  Gran: "oty",
  Grek: "aat bgx cpg ecr el ell grc oos pnt scx sxc tsd txh uum xbc xln xpg yej",
  Gujr: "cdi dhn dho dub gas gbl gu guj prp",
  Guru: "pa pan",
  Hang: "jje okm",
  Hani: "how oko swi zch zeh zgb zgm zgn zhd zlj zln zlq zqe zyg zyn zzj",
  Hans: "cdo cjy cmn cnp csp czh gan hak hnm hsn luh nan sjc wuu yue-CN zh",
  Hant: "cmn-AU cmn-BN cmn-GB cmn-GF cmn-HK cmn-ID cmn-MO cmn-PA cmn-PF cmn-PH cmn-SR cmn-TH cmn-TW cmn-US cmn-VN hak-TW ltc lzh nan-MO nan-TW yue zh-AU zh-BN zh-GB zh-GF zh-HK zh-ID zh-MO zh-PA zh-PF zh-PH zh-SR zh-TH zh-TW zh-US zh-VN",
  Hatr: "mis",
  Hebr: "aij aju czk hbo he heb huy itk iw jbe ji jpa jpr jrb jye lad lsd trg ydd yhd yi yid yih yud zrp",
  Hluw: "hlu xhu xlu",
  Hmnp: "hnj",
  Inds: "xiv",
  Ital: "ett nrc osc pgn umc xhr xlp xtg xve",
  Java: "osi tes",
  Jpan: "ams ja jpn yoi",
  Jurc: "juc",
  Kali: "eky kvy kyu",
  Kana: "ain ryu",
  Khar: "pgd pra",
  Khmr: "brb khm km krr krv okz pcb rka smu tpu xhm xkk",
  Kits: "zkt",
  Knda: "brw kan kfa kfd kfg kn sle tcy vmd",
  Kore: "ko kor",
  Kthi: "bh",
  Lana: "cuu kkh nod stu",
  Laoo: "alk brv kgd kjg kuf lao lbo llo lo ncq nev ngt oyb pho pnx sct sqq sss tth tto",
  Latf: "gml",
  Latg: "mga",
  Latn: "aa aaa aab aac aad aae aag aah aai aak aal aam aan aap aaq aar aas aau aaw aax aaz aba abb abc abd abe abf abg abi abj abm abn abo abp abq-TR abr abs abt abu abw abx aby abz aca acb acd ace acf ach aci ack acl acn acp acr acs act acu acv acy acz ada adb add ade adg adh adi adj adl adn ado adq adr adt adu adw adz aea aek ael aem aer aes aeu aew aey aez af afd afe afh afi afk afn afo afp afr afs afu afz aga agb agc agd age agf agg agh agk agl agm agn ago agp agq agr ags agt agu agv agw agy agz aha ahb ahh ahi ahk ahl ahm ahn ahp ahs aht aia aic aid aie aif aig aik ail aim aip air ais ait aiw aix aiy aja ajg aji ajn ajw ajz ak aka akb akc akd ake akf akg akh aki akj akl akm ako akp akq akr aks akt aku akw akx aky akz ala alc ald ale alf alh ali alj alm aln alo alp alq als alu alx aly alz ama amb amc ame amf amg ami amj amk aml amm amn amo amp amq amr amt amu amv amx amy amz an ana anb anc and ane anf ang anh anj ank anl anm ann ano ans ant anv anw anx any anz aoa aob aoc aod aoe aof aog aoh aoi aoj aok aol aom aon aor aos aox aoz apb ape apf apg api apj apk apl apm apn apo app apq apr aps apt apu apv apw apx apy apz aqd aqg aqk aqm aqn aqp aqr aqt aqz ard are arg arh ari arj ark arl arn aro arp arr aru arv arw arx asa asb asc asd asg ash asi asj asl asn aso ass ast asu asv asx asy asz ata atb atc atd ate atg ati atj atk atl atm ato atp atq atr ats att atu atw atx aty atz aua auc aud aue aug auh aui auk aul aum aun auo aup auq aur aut auu auw aux auy avb avi avk avm avn avo avs avt avu avv awb awc awe awg awh awi awk awm awo awr aws awt awu awv aww awx awy axb axe axg axk axl axx ay aya ayb ayc ayd aye ayg ayi ayk aym ayo ayq ayr ays ayt ayu ayx ayy ayz az azd aze azg azj azm azn azo azt azz baa bab bac bae baf bag bah baj bam ban bao bar bas bau bav baw bay baz bba bbb bbc bbd bbe bbf bbg bbi bbj bbk bbm bbn bbo bbp bbq bbr bbs bbt bbu bbv bbw bbx bby bbz bca bcb bcd bce bcf bcg bch bci bcj bck bcl bcm bcn bco bcp bcr bcs bct bcu bcv bcw bcy bcz bda bdb bdc bdd bde bdf bdg bdh bdi bdj bdk bdl bdm bdn bdo bdp bdq bdr bds bdt bdu bdw bdx bdy bea beb bec bed bef beh bei bek bem beo bep beq bes bet beu bev bew bex bey bez bfa bfc bfd bfe bff bfg bfh bfj bfl bfm bfn bfo bfp bfs bfx bga bgb bgf bgg bgi bgj bgm bgo bgr bgs bgt bgu bgv bgy bgz bhc bhf bhg bhk bhl bhp bhq bhr bhs bhv bhw bhy bhz bi bia bib bic bid bie bif big bij bik bil bim bin bio bip biq bir bis bit biu biv biw biz bja bjb bjc bjd bjg bjh bji bjk bjl bjn bjo bjp bjq bjr bjs bjt bju bjv bjw bjx bjy bjz bka bkb bkc bkd bkf bkg bkh bki bkj bkl bkm bkn bko bkp bkq bkr bks bkt bku bkv bkw bkx bky bkz bla blb blc bld ble blf blg blh bli blj bll blm bln blo blp blq blr bls blv blw blx bly blz bm bma bmb bmc bmd bme bmf bmg bmh bmi bmk bml bmm bmn bmo bmp bmq bmr bms bmu bmv bmw bmx bmy bmz bna bnb bnc bnd bne bnf bng bni bnj bnk bnm bnn bno bnp bnq bnr bnu bnv bnw bnx bny bnz boa bob boe bof boh boi boj bok bol bom bon boo bop boq bor bos bot bou bov bow box boy boz bpa bpb bpc bpd bpe bpg bpi bpj bpk bpl bpm bpo bpp bpq bpr bps bpt bpu bpv bpw bpz bqa bqb bqc bqd bqf bqg bqj bqk bql bqm bqo bqp bqq bqr bqs bqt bqu bqv bqw bqx bqz br brc bre brf brg bri brj brl brm brn brp brq brr brs brt bru bry brz bs bsa bsb bsc bse bsf bsi bsj bsl bsm bsn bso bsp bsq bsr bss bsu bsv bsw bsx bsy bta btb btc bte btf btg bth bti btj btn bto btp btq btr bts btt btu btw btx bty btz bub buc bud bue buf bug buh bui buj buk bum bun buo bup buq bus but buu buv buw bux buy buz bva bvb bvc bvd bve bvf bvg bvh bvi bvj bvk bvm bvn bvo bvq bvr bvt bvu bvv bvw bvx bvy bvz bwa bwb bwc bwd bwf bwg bwh bwi bwj bwk bwl bwm bwo bwp bwq bwr bws bwt bwu bww bwx bwy bwz bxa bxb bxc bxf bxg bxh bxi bxj bxk bxl bxn bxo bxp bxq bxs bxv bxw bxz bya byb byc byd bye byf byi byj byk byl bym byp byr bys byv byx byz bza bzb bzc bzd bze bzf bzh bzj bzk bzl bzm bzn bzo bzp bzq bzr bzt bzu bzv bzw bzx bzy bzz ca caa cab cac cad cae caf cag cah caj cak cal cam can cao cap caq car cas cat cav caw cax cay caz cbb cbc cbd cbg cbi cbj cbk cbl cbo cbq cbr cbs cbt cbu cbv cbw cby cca ccc ccd cce ccg cch ccj ccl ccm cco ccr cdf cdr cea ceb ceg cek cen ces cet cey cfa cfd cfg cfm cga cgc cgg ch cha chb chc chd chf chh chj chk chl chn cho chp chq cht chw chy chz cia cib cic cid cie cim cin cip cir ciw ciy cje cjh cjk cjn cjo cjp cjr cjs cjv cka ckl ckm ckn cko ckq ckr cks cku ckv ckx cky ckz cla clc cle cli clj clk cll clm clo clt clu cly cma cme cmi cmk cml cmm cmo cmr cms cmt cnb cnc cng cnh cni cnk cnl cnq cns cnt cnw cnx co coa cob coc cod coe cof coh coj cok col com con coo coq cor cos cot cou cow cox coy coz cpa cpb cpc cpi cpn cpo cps cpu cpx cpy cqd cqu cra crb crc crd crf crg cri crn cro crq crr crs crt crv crw crx cry crz cs csa csb csi csk csm cso css cst csv csy csz cta ctc cte cth ctl ctm cto ctp cts ctu ctz cua cub cuc cug cuh cui cuj cuk cul cuo cup cut cuv cux cuy cvg cvn cwa cwb cwe cwg cwt cxh cy cya cyb cym cyo czn czt da daa dac dad dae daf dag dah dai daj dak dal dam dan dao das dau dav daw dax daz dba dbb dbd dbe dbf dbg dbi dbj dbl dbm dbn dbo dbp dbq dbt dbu dbv dbw dby dcr dda ddd dde ddg ddi ddj ddn ddr dds ddw de dec ded dee deg dei dek del dem den dep deq des deu dev dez dga dgb dgc dgd dge dgg dgh dgi dgk dgn dgr dgs dgt dgw dgx dgz dhg dhl dhm dhr dhs dhu dhv dhx dia dib dic did dif dig dih dii dij dik dil din dio dip diq dir dis dit diu diw dix diy diz dja djb djc djd dje djf dji djj djk djl djm djn djo djr dju djw dkg dkk dkr dks dkx dlm dln dma dmb dmc dmd dme dmg dmm dmo dmr dms dmu dmv dmw dmx dmy dna dnd dne dni dnj dnk dnn dno dnr dnt dnw dny doa dob doc doe dof doh dok dol don doo dop dor dos dot dov dow doy dpp drc drg dri drl drn dro drr drt dru dsb dsh dsi dsk dsn dsq dta dtb dtd dth dti dtk dtm dto dtp dtr dts dtt dtu dua duc dud due duf dug dui duj duk dul dum dun duo dup duq dur duu duv duw dux duy duz dva dwa dwl dwr dws dwu dww dwy dya dyb dyd dyg dyi dym dyn dyo dyr dyu dyy dza dzd dze dzg dzn eaa ebc ebg ebk ebo ebr ebu ee efa efe efi ega egl egm ego ehu eip eit eiv eja eka ekc eke ekg eki ekk ekl ekm eko ekp ekr ele elk elm elo elu ema emb eme emi emk emm emn emp ems emw emx emz en ena enb enc end eng enl enm enn eno enq enr env enw enx eo eot epi epo erg erh eri erk err ers ert erw es ese esi esk esm esq ess est esu esy et etb etc etn eto etr ets etu etx etz eu eud eus evh ewe ewo ext eya eyo eza eze faa fab fad faf fag fah fai faj fak fal fam fan fao fap far fat fau fax fbl fer ff ffi ffm fgr fi fie fif fij fil fin fip fir fit fiw fj fkk fkv fla flh fli fll fln flr fly fmp fnb fng fni fo fod foi fom fon for fos fpe fqs fr fra frc frd frk frm fro frp frq frr frs frt fry fuc fud fue fuf fuh fui ful fum fun fuq fur fut fuu fuv fuy fvr fwa fwe fy ga gaa gab gac gad gae gaf gag gah gai gaj gak gal gam gao gap gar gat gav gaw gax gay gaz gba gbb gbc gbd gbe gbf gbg gbh gbi gbn gbo gbp gbq gbr gbs gbu gbv gbw gbx gby gcc gcd gce gcf gcl gcn gcr gct gd gdc gdd gde gdf gdg gdh gdi gdj gdk gdl gdm gdn gdq gdr gdt gdu gea geb gec ged gef geg geh gei gej gek gel geq ges gev gew gex gey gfk gfx gga ggb ggd gge ggk ggl ggr ggt ggu ggw ghc ghk ghn ghs gia gib gic gid gie gih gil gim gip giq gir gis git gix giy giz gji gjm gjn gjr gka gkd gke gkn gko gkp gku gl gla glb glc gle glg gli glj gll glo glr glu glv glw gma gmb gmd gmg gmh gmm gmn gmr gmu gmx gmz gn gna gnb gnc gnd gne gng gnh gni gnj gnk gnl gnm gnn gnq gnr gnt gnu gnw gnz goa gob goc god gog goh goi gol goo gop goq gor gos gou gov gow gox goy gpa gpe gpn gqa gqn gqr grb grd grg grh gri grj grm grn grq grs grv grw grx gry grz gsl gsn gso gsp gsw gta gti gtu gua gub guc gud gue guf gug guh gui guk gul gum gun guo gup guq gur gut guu guv guw gux guz gv gva gvc gve gvf gvj gvl gvm gvn gvo gvp gvs gvy gwa gwb gwd gwe gwg gwi gwj gwm gwn gwr gwu gww gwx gxx gya gyb gyd gye gyf gyg gyi gyl gym gyn gyr gyy gyz gza gzn ha haa had hae hag hah hai haj hal ham han hao hap haq has hat hau hav haw hax hay hba hbb hbn hbs hbu hch hdn hed heg heh hei hem her hgm hgw hhi hhr hhy hia hib hid hig hih hij hik hil hio hir hiw hix hji hka hke hkk hla hld hlt hma hmb hmf hmm hmn hmo hmp hmr hms hmt hmu hmv hmw hmy hmz hna hng hnh hni hnn hns ho hoa hob hod hoe hoi hol hom hoo hop hor hot hov hr hra hrc hre hrk hrm hro hrp hrr hru hrv hrw hrx hsb ht hti hto hts htu hu hub huc hud hue huf hug huh hui huk hul hum hun hup hur hus huu huv huw hux hvc hve hvk hvn hvv hwa hwc hwo hya hz ia iai ian iap iar iba ibb ibd ibe ibg ibh ibi ibl ibm ibn ibo ibr ibu iby ica ich icr id ida idb idc idd ide idi ido idr ids idt idu ie ifa ifb ife iff ifk ifm ifu ify ig igb ige igg igl igm ign igo igs igw ihb ihi ihp ihw iin ijc ije ijj ijn ijs ik ikh iki ikk ikl iko ikp ikr ikt ikv ikw ikx ikz ila ilb ile ilg ili ilk ill ilm ilo ilp ilu ilv ime imi iml imn imo imr ims imt in ina inb ind ing inj inn ino inp inz io iou iow ipi ipk ipo iqu iqw ire irh iri irk irn irx iry is isa isc isd ish isi isl ism isn iso ist isu it ita itb itd ite iti itm ito itr its itt itv itw itx ity itz ium ivb ivv iwk iwm iwo iws ixc ixl iya iyo iyx izh izi izm izr izz jaa jab jac jae jaf jah jaj jak jal jam jan jao jaq jar jas jau jav jax jay jaz jbi jbj jbk jbm jbo jbr jbt jbu jbw jeb jeh jei jek jel jen jer jet jeu jgb jgk jgo jhi jia jib jic jid jie jig jil jim jit jiu jiv jiy jjr jka jkm jko jku jle jma jmb jmc jmd jmi jmn jmr jms jmw jmx jng jni jnj job jod jor jow jqr jra jrr jrt jru jua jub jud juh jui juk jum juo jup jur jut juu juw jv jvd jvn jw jwi jyy kab kac kad kag kah kai kaj kak kal kam kao kaq kau kav kax kay kba kbb kbc kbe kbh kbi kbj kbk kbl kbm kbn kbo kbp kbq kbr kbs kbt kbv kbw kbx kbz kcb kcc kcd kce kcf kcg kch kci kcj kck kcl kcm kcn kco kcp kcq kcs kct kcu kcv kcw kcz kda kdc kdd kde kdf kdg kdh kdi kdj kdk kdl kdm kdn kdp kdr kdv kdw kdx kdy kdz kea keb kec ked kee kef keg keh kei kek kel kem ken keo ker kes keu kew kez kff kfl kfn kfo kfv kfw kfz kg kga kgb kge kgf kgh kgk kgl kgm kgo kgp kgq kgr kgs kgt kgu kgv kgw kgx kha khc khd khe khh khj khl khp khq khr khs khu khx khy khz ki kia kib kic kid kie kig kih kii kij kik kil kin kio kiq kir-TR kis kit kiu kiv kiw kix kiy kiz kj kja kjb kjc kjd kje kji kjj kjk kjm kjn kjq kjr kjs kju kjv kjx kjy kka kkb kkc kkd kke kkg kki kkj kkk kkl kkm kko kkp kkq kkr kks kku kkv kkw kkx kky kkz kl kla klb klc kld klf klg klh kli klk kll klm kln klo klp klq kls klt klu klv klw klx kly klz kma kmb kmc kmd kme kmf kmg kmh kmi kmk kml kmm kmn kmo kmp kmq kmr kms kmt kmu kmv kmw kmx kmy kna knb knc knd kne knf kng kni knj knk knl knm kno knp knq knr kns knt knu knv knw knx kny knz koa koc kod koe kof kog koh koj kol kon koo kop koq kos kot kou kov kow koy koz kpa kpc kpd kpe kpf kpg kph kpi kpj kpk kpl kpm kpn kpo kpq kpr kps kpu kpw kpx kpz kqa kqb kqc kqe kqf kqg kqh kqi kqj kqk kql kqm kqn kqo kqp kqq kqr kqs kqt kqu kqv kqw kqx kqz kr krb krd kre krf krh kri krj krl krm krn krp krs krt krw krx kry krz ksa ksb ksc ksd kse ksf ksg ksh ksi ksj ksk ksl ksm ksn kso ksp ksq ksr kss kst ksv ksx kta ktc ktd ktf ktg kth kti ktj ktk ktm ktn kto ktq ktr kts ktt ktu ktv ktw ktx kty ktz ku kua kub kuc kud kue kug kuh kui kuj kuk kul kun kuo kup kuq kur kus kut kuu kuv kuw kux kuy kuz kvb kvc kvd kve kvf kvg kvh kvi kvj kvl kvm kvn kvo kvp kvr kvs kvv kvw kvz kw kwa kwb kwc kwd kwe kwf kwg kwh kwi kwj kwk kwl kwm kwn kwo kwp kwq kwr kws kwt kwu kwv kww kwy kwz kxa kxb kxc kxd kxe kxi kxj kxn kxo kxq kxr kxt kxv kxw kxx kxy kxz ky-TR kya kyb kyc kyd kye kyf kyg kyh kyi kyj kyk kyl kym kyn kyo kyq kyr kys kyt kyx kyy kyz kza kzb kzc kzd kze kzf kzi kzj kzk kzl kzm kzn kzo kzp kzr kzs kzt kzu kzv kzw kzx kzy kzz la laa lac lag lai laj lak lal lam lan lap laq lar las lat lau lav law lax laz lb lbb lbi lbk lbl lbn lbq lbt lbu lbv lbw lbx lby lbz lcc lcd lce lcf lch lcl lcm lcq lcs lda ldb ldd ldg ldh ldi ldj ldk ldl ldm ldn ldo ldp ldq lea leb lec led lee lef leg leh lei lej lek lel lem len leo leq ler les let leu lev lew lex ley lfa lfb lfn lg lga lgb lgg lgh lgi lgk lgl lgm lgn lgo lgq lgr lgt lgu lgz lha lhh lhi lhn lht lhu li lia lib lic lid lie lig lih lij lik lil lim lin lio lip liq lir lit liu liv liw lix liy liz lja lje lji ljl ljp ljw ljx lka lkb lkc lkd lke lkj lkl lkm lkn lko lkr lks lkt lku lky lla llb llc lld lle llf llg lli llj llk lll llm lln llp llq llu llx lma lmb lmc lmd lme lmf lmg lmi lmj lmk lml lmm lmo lmp lmq lmr lmu lmv lmw lmx lmy lmz ln lna lnb lnd lng lnh lni lnj lnl lnm lnn lno lns lnu lnw lnz loa lob loc loe log loh loi loj lok lol lom lon loo lop loq lor los lot lou low lox loz lpa lpe lpn lpx lqr lra lre lrg lri lrm lrn lro lrt lrv lrz lse lsi lsm lsr lt ltg lth lti ltn lto lts ltu ltz lu lua lub luc lud lue luf lug lui luj lul lum lun luo lup luq lur lus lut luw luy lv lva lvi lvk lvl lvs lvu lwa lwe lwg lwh lwo lwt lww lxm lyn lzl lzn lzz maa mab mad mae maf mah maj mak mam man maq mas mat mau mav maw max maz mba mbb mbc mbd mbe mbf mbh mbi mbj mbk mbl mbm mbn mbo mbp mbq mbr mbs mbt mbu mbv mbw mbx mbz mca mcb mcc mcd mce mcf mcg mch mci mcj mck mcl mcm mcn mco mcp mcq mcr mcs mct mcu mcv mcw mcx mcy mcz mda mdb mdc mdd mdg mdh mdi mdj mdk mdm mdn mdp mdq mdr mds mdt mdu mdv mdw mdz mea meb mec med mee meg meh mej mek mel mem men meo mep meq mer mes met meu mev mew mey-SN mez mfb mfc mfd mfe mff mfg mfh mfj mfk mfl mfm mfn mfo mfp mfq mfr mft mfu mfv mfw mfx mfy mfz mg mgb mgc mgd mge mgf mgg mgh mgi mgj mgk mgl mgm mgn mgo mgq mgr mgs mgt mgu mgv mgw mgy mgz mh mhb mhc mhd mhe mhf mhg mhi mhk mhl mhm mhn mho mhp mhq mhs mht mhu mhw mhx mhy mhz mi mia mib mic mie mif mig mih mii mij mik mil mim min mio mip miq mir mit miu miw mix miy miz mjb mjc mjd mje mjg mjh mji mjj mjk mjm mjn mjs mjw mjx mjy mka mkc mkf mkj mkk mkl mkn mko mkp mkq mkr mks mkt mku mkv mkw mkx mky mkz mla mlb mlc mle mlg mlh mli mlj mlk mll mln mlo mlp mlq mlr mls mlt mlu mlv mlw mlx mlz mma mmb mmc mmd mme mmf mmg mmh mmi mmm mmn mmo mmp mmq mmr mmt mmu mmv mmw mmx mmy mmz mna mnb mnd mne mnf mng mnh mnk mnl mnm mnn mnp mnq mnr mnu mnv mnx mny mnz mo moa moc mod moe mog moh moi moj mok mom moo mop moq mor mos mot mou mov mow mox moy moz mpa mpb mpc mpd mpe mpg mph mpi mpj mpk mpl mpm mpn mpo mpp mpq mpr mps mpt mpu mpv mpw mpx mpy mqa mqb mqc mqe mqf mqg mqh mqi mqj mqk mql mqm mqn mqo mqp mqq mqr mqs mqt mqu mqv mqw mqx mqy mqz mrb mrc mrf mrg mrh mri mrk mrl mrm mrn mrp mrq mrs mrt mru mrv mrw mrx mry mrz ms msa msb msc mse msf msg msh msi msj msk msl msm msn mso msp msq mss mst msu msv msw msx msy msz mt mta mtb mtc mtd mte mtf mtg mth mti mtj mtk mtl mtn mto mtp mtq mts mtt mtu mtv mtw mtx mty mua mub muc mue mug muh mui muj mum muo muq mur mus muu mux muy mva mvb mvd mvg mvh mvk mvl mvn mvo mvp mvq mvr mvs mvt mvu mvv mvw mvx mwa mwb mwc mwe mwf mwg mwh mwi mwj mwk mwl mwm mwn mwo mwp mwq mws mwu mwv mww mwx mwy mwz mxa mxb mxc mxd mxe mxf mxg mxh mxi mxj mxk mxl mxm mxn mxo mxp mxq mxr mxs mxt mxu mxv mxw mxx mxy mxz myb myc myd mye myf myg myh myj myk myl myo myp myq myr myt myu myw myx myy mza mzd mze mzh mzi mzj mzk mzl mzm mzo mzp mzq mzr mzt mzu mzv mzw mzx mzz na naa nab nac nad nae naf nag naj nak nal nam nap naq nar nas nat nau nav naw nax nay naz nb nba nbb nbc nbd nbe nbf nbh nbi nbj nbk nbl nbm nbn nbo nbp nbq nbr nbt nbu nbv nbw nby nca ncb ncc nce ncf ncg nch nci ncj nck ncl ncm ncn nco ncp ncr nct ncu ncx ncz nd nda ndb ndc ndd nde ndg ndh ndi ndj ndk ndl ndm ndn ndo ndp ndq ndr nds ndt ndu ndv ndw ndx ndy ndz nea neb nec ned nee nej nek nem nen neo neq ner net neu nex ney nez nfa nfd nfl nfr nfu ng nga ngb ngc ngd nge ngg ngh ngi ngj ngk ngl ngm ngn ngo ngp ngq ngr ngs ngu ngv ngw ngx ngy ngz nha nhb nhc nhd nhe nhf nhg nhi nhk nhm nhn nho nhp nhq nhr nht nhu nhv nhw nhx nhy nhz nia nib nid nie nif nig nih nii nij nik nil nim nin niq nir nis niu niw nix niy niz nja njb njd njh nji njj njl njm njn njo njr njs njt nju njx njy njz nka nkb nkc nkd nke nkf nkg nkh nki nkj nkk nkm nkn nko nkq nkr nks nkt nku nkv nkw nkx nkz nl nla nlc nld nle nlg nlj nlk nlo nlq nlu nlv nlw nly nlz nma nmb nmc nmd nme nmf nmg nmh nmi nmj nmk nml nmn nmo nmp nmq nmr nms nmt nmu nmv nmw nmx nmz nn nna nnb nnc nnd nne nnf nng nnh nni nnj nnk nnl nnm nnn nno nnq nnr nns nnt nnu nnv nnw nnx nny nnz no noa nob noc nof noh noj nok nol nom nop noq nor not nou nov now noy npg nph npl npn npo nps npu npx npy nqg nqk nql nqm nqn nqq nqt nqy nr nra nrb nre nrf nrg nri nrk nrl nrm nrp nrt nru nrx nrz nsa nsb nsc nse nsg nsh nsm nsn nso nsq nss nsu nsw nsx nsy nsz ntd nte ntg nti ntj ntk ntm nto ntp ntr nts ntu ntw ntx nua nuc nud nue nuf nug nuh nui nuj nuk nul num nun nuo nup nuq nur nus nut nuu nuv nuw nux nuy nuz nv nvh nvm nvo nwa nwb nwe nwg nwi nwm nwo nwr nww nwy nxa nxd nxe nxg nxi nxk nxl nxn nxo nxq nxr nxu nxx ny nya nyb nyc nyd nye nyf nyg nyh nyi nyj nyk nym nyn nyo nyp nyr nys nyt nyu nyv nyx nyy nza nzb nzd nzi nzk nzm nzr nzu nzy nzz obi obk obl obo obt obu oc oca oci oco ocu oda odt odu ofo ofs ofu ogb ogc ogg ogo ogu ohu oia oie oin ojb ojc ojg ojv ojw oka okb okc okd oke okg oki okk okr oks oku okv okx olb old olk olm olo olr olt olu om oma omb omc omg omi oml omo omt omu omw ona one ong oni onj onk onn ono onp onr ons ont onu onx ood oor opa opk opm opo opt opy ora orc ore org orm orn oro orr ors orw orx orz oso osp ost osu osx otd ote oti otl otm otn otq otr ots ott otu otw otx otz oub oue oum oun ovd owi owl oyd oym oyy ozm pab pac pad pae paf pag pah pai pak pam pao pap par pas pat pau pav paw pax pay paz pbb pbc pbe pbf pbg pbh pbi pbl pbm pbn pbo pbp pbr pbs pbv pby pca pcc pcd pck pcm pcn pcp pcw pda pdc pdn pdo pdt pdu pea peb ped pee pef pei pej pek pel pem pep peq pev pex pey pez pfa pfe pfl pga pgi pgk pgs pgu phg phh phm pi-GB pia pib pic pid pie pif pig pih pii pij pil pim pin pio pip pir pis pit piu piv piw pix piy piz pjt pkb pkg pkh pkn pko pkp pku pl pla plb plc pld ple plg plh pli-GB plj pln plo plr pls plt plu plv plw plz pma pmb pmc pmd pme pmf pmi pmj pmk pml pmm pmn pmo pmq pmr pms pmt pmw pmx pmy pmz pna pnc pnd pne png pnh pni pnj pnk pnl pnm pnn pno pnp pnq pnr pns pnt-TR pnv pnw pny pnz poc poe pof pog poh poi pok pol pom pon poo pop poq por pos pot pov pow poy ppe ppi ppk ppl ppm ppn ppo ppp ppq ppr pps ppt pqa pqm pre prf prg prh pri prk prm pro prq prr pru prw psa pse psm psn psq pss psw psy pt pta pth pti ptn pto ptp ptr ptt ptu ptv ptw pua pub puc pud pue puf pug pui puj puo pup puq pur put puu puw pux puy puz pwa pwb pwg pwi pwm pwn pxm pye pym pyn pyu pyy pze pzh pzn qu qua qub quc qud que quf qug quh qui quk qul qum qun qup quq qur qus quv quw qux quy quz qva qvc qve qvh qvi qvj qvl qvm qvn qvo qvp qvs qvw qvz qwa qwc qwh qwm qws qwt qxa qxc qxh qxl qxn qxo qxp qxr qxt qxu qxw qya qyp rac rad rag rai rak ram ran rao rap rar raw rax ray raz rbk rbl rbp rcf rea reb ree reg rej rel rem ren res ret rey rga rgn rgr rgs rgu rhp ria rif ril rim rin rir rit riu rjg rkb rkh rkm rkw rm rma rmb rmc rmd rme rmf rmg rmh rmk rml rmm rmn rmo rmp rmq rmu rmw rmx rmy rn rnd rng rnl rnn rnr rnw ro rob roc rod roe rof rog roh rol rom ron roo rop ror rou row rpn rpt rri rrm rro rrt rsb rsw rtc rth rtm rub ruc ruf rug rui ruk run ruo rup ruq ruu ruy ruz rw rwa rwk rwl rwm rwo rxd rxw saa sab sac sad sae saf sag saj sak sao sap saq sar sas sau sav saw sax say sba sbb sbc sbd sbe sbg sbh sbi sbj sbk sbl sbm sbo sbp sbq sbr sbs sbt sbv sbw sbx sby sbz sc scb sce scf scg sch sci scn sco scs scv scw scz sda sdc sde sdj sdk sdm sdn sdo sdq sdu sdx se sea seb sec sed see sef seg seh sei sej sek sen seo sep seq ser ses set seu sev sew sey sez sfe sfw sg sga sgb sgc sgd sge sgi sgm sgp sgs sgu sgz sh sha shb shc she shg shh shj shk shl sho shp shq shr shs sht shw shy shz sib sid sie sif sig sih sii sij sik sil sim siq sir sis siu siv siw six sja sjb sje sjg sjk sjl sjm sjr sju sjw sk ska skc skd ske skf skg skh ski skm skn sko skp skq sks skt sku skv skw skx sky skz sl slc sld slg slh sli slj slk sll slm sln slp slr slu slv slw slx sly slz sm sma smb smc smd sme smf smg smj smk sml smn smo smq smr sms smt smw smx smz sn sna snb snc sne snf sng snh sni snj snk snl snm snn sno snp snq snr sns snu snv snw snx sny snz so sob soc sod soe sok sol som soo sop soq sor sos sot sov sow sox soy soz spa spb spc spd spe spg spi spk spl spm spn spo spp spq spr sps spy sq sqa sqh sqi sqm sqn squ sr-ME sr-RO sr-TR sra src srd sre srf srg sri srk srl srm srn sro srp-ME srp-RO srp-TR srq srr srs srt sru srv srw sry ss ssb ssc ssd sse ssf ssg ssj ssl ssm ssn sso ssq sst ssu ssv ssw ssx ssy ssz st sta stb std ste stf stg sth sti stj stk stl stm stn sto stp stq str stt stw su sua sub suc sue sug sui suj suk sul sum sun suo suq sur sus sut suv suw suy sv svb svc sve svm svs sw swa swc swe swf swg swh swj swk swm swo swp swq swr sws swt swu sww swx swy sxb sxe sxk sxn sxr sxs sxw sya syb syi syk sym syo sys syx sza szb szc szd szg szl szn szp szv szw szy taa tac tad tae taf tag tah tak tal tan tao tap taq tar tas tau tav taw tax tay taz tba tbb tbc tbd tbe tbf tbg tbh tbi tbj tbl tbm tbn tbo tbp tbs tbt tbu tbv tbw tbx tby tbz tca tcb tcc tcd tce tcf tcg tch tci tck tcm tcp tcq tcs tcu tcw tcz tdc tde tdi tdj tdk tdl tdm tdn tdo tdq tdr tds tdt tdu tdv tdx tdy tea teb tec ted tee tef teg teh tei tek tem ten teo tep teq ter tet teu tev tew tex tey tez tfi tfn tfo tfr tft tga tgb tgc tgd tgh tgi tgj tgl tgn tgo tgp tgq tgs tgt tgu tgv tgw tgx tgy tgz thd thh thk thp tht thu thv thy thz tic tif tih tii tik til tim tio tip tiq tis tit tiu tiv tiw tix tiy tja tjg tji tjj tjm tjn tjp tjs tju tjw tk tka tkd tke tkf tkg tkl tkm tkp tkq tkr tku tkv tkw tkx tkz tl tla tlb tlc tld tlf tlg tli tlj tlk tll tlm tln tlp tlq tlr tls tlt tlu tlv tlw tlx tly tma tmb tmc tmd tme tmf tmg tmh tmi tmj tml tmm tmn tmo tmp tmq tmt tmu tmv tmw tmy tmz tn tna tnb tnc tnd tne tng tnh tni tnk tnl tnm tnn tno tnp tnq tnr tns tnt tnw tnx tny to tob toc tod tof tog toh toi toj tok tol tom ton too top toq tor tos tou tow tox toy toz tpa tpc tpe tpf tpg tpi tpj tpk tpl tpm tpn tpp tpr tpt tpv tpw tpx tpy tpz tqb tql tqm tqn tqo tqp tqt tqu tqw tr trb trc tre trf trh tri trj trl trn tro trp trq trr trs trt tru trv trx try trz ts tsa tsb tsc tsg tsh tsi tsl tsn tso tsp tsr tst tsu tsv tsw tsx tsz tta ttb ttc ttd tte ttf tti ttj ttk ttl ttm ttn ttp ttq ttr ttt ttu ttv ttw tty tua tub tuc tud tue tuf tug tuh tui tuj tuk tul tum tun tuo tuq tur tus tuu tuv tux tuy tuz tva tvd tve tvg tvi tvk tvl tvm tvo tvs tvt tvu tvw tvx tw twa twb twc twd twe twf twg twh twl twn two twp twq twr twt twu tww twx twy txa txc txe txi txj txm txn txq txs txt txu txx txy ty tya tye tyh tyi tyj tyl tyn typ tys tyt tyu tyx tyy tyz tzh tzj tzl tzm tzn tzo tzx uam uar uba ubi ubl ubr ubu uby uda udj udl udu ues ufi ugb uge uha uhn uis uiv uji uka ukg ukh ukk ukp ukq uku ukv ukw uky ula ulb ule ulf uli ulk ulm uln ulu ulw uly uma umb umd umg umi umm umn umo ump umr ums umu una une ung uni unk unm unn unp unu unz uok uon upi upv ura urb urc ure urf urg urh uri urm urn uro urp urr urt uru urv urw urx ury urz usa usi usk usp uss usu uta ute uth utp utr utu uun uur uve uvh uvl uwa uya uz uzb uzn vae vag vaj val vam van vao vap var vau vbb vbk ve vec vem ven veo vep ver vi vic vid vie vif vig vil vin vit viv vka vki vkj vkk vkl vkm vkn vko vkp vkt vku vkz vlp vls vma vmb vmc vme vmf vmg vmi vmj vmk vml vmm vmp vmq vmr vms vmu vmv vmw vmx vmy vmz vnk vnm vnp vo vol vor vot vra vro vrs vrt vto vum vun vut vwa wa waa wab wac wad wae waf wag wah wai waj wam wan wao wap waq war was wat wau wav waw wax way waz wba wbb wbe wbf wbh wbi wbj wbl wbm wbp wbt wbv wbw wca wci wdd wdg wdj wdk wdt wdu wdy wec wed weg weh wei wem weo wep wer wes wet weu wew wfg wga wgb wgg wgi wgo wgu wgw wgy wha whg whk whu wib wic wie wif wig wih wii wij wik wil wim win wir wiu wiv wiy wja wji wka wkd wkr wkw wky wla wlg wlh wli wlk wlm wln wlo wlr wls wlu wlv wlw wlx wma wmb wmc wmd wmh wmi wmm wmn wmo wms wmt wmw wmx wnb wnc wnd wng wnk wnm wnn wno wnp wnu wnw wny wo woa wob woc wod woe wof wog woi wok wol wom won woo wor wos wow wpc wra wrb wrg wrh wri wrk wrl wrm wro wrp wrr wrs wru wrv wrw wrx wrz wsa wsi wsk wsr wss wsu wtb wtf wth wti wtk wtw wua wub wud wul wum wun wur wut wuv wux wuy wwa wwb wwo wwr www wxw wya wyb wyi wym wyn wyr wyy xaa xab xad xai xaj xak xam xao xap xar xat xau xav xaw xay xba xbb xbd xbe xbg xbi xbj xbm xbn xbp xbr xbw xby xch xcn xcw xcy xda xdc xdk xdo xdy xed xeg xem xer xes xet xeu xfa xgb xgd xgf xgg xgi xgm xgr xgu xgw xh xho xhv xia xii xin xir xiy xjb xjt xkb xkd xke xkg xkh xkl xkn xkq xkr xks xkt xku xkv xkw xkx xky xkz xla xlb xlo xls xma xmb xmc xmd xmg xmh xmj xmm xmo xmp xmq xmt xmu xmv xmw xmx xmy xmz xnb xni xnj xnk xnm xnn xno xnq xnt xnu xny xnz xoc xod xog xoi xok xom xon xoo xop xor xow xpa xpb xpd xpe xpf xph xpj xpk xpl xpn xpo xpq xpt xpv xpw xpx xpz xra xrb xrd xre xrg xri xrq xrr xrt xru xrw xsb xse xsh xsi xsj xsl xsm xsn xsp xsq xsu xsy xta xtb xtc xtd xte xth xti xtj xtl xtm xtn xtp xts xtt xtu xtv xtw xty xtz xud xul xum xun xuo xup xut xuu xvn xvo xvs xwa xwc xwd xwe xwj xwk xwl xwr xwt xww xxb xxk xxm xxr xxt xya xyb xyj xyk xyl xyt xyy xzp yaa yab yac yad yae yaf yag yah yaj yak yal yam yan yao yap yaq yar yas yat yau yav yaw yax yay yaz yba ybb ybe ybj ybl ybm ybn ybo ybx yby ycl ycn ycr yda yde ydk yec yee yei yel yen yer yes yet yev yey yga ygi ygl ygm ygr ygu ygw yia yii yij yil yim yir yis yiy yka yki ykk ykm yko ykr yky yla ylb yle ylg yli yll ylr ylu yly ymb yme ymg ymk yml ymm ymn ymo ymp ynb ynd yng ynl ynn ynq yns ynu yo yob yog yok yol yom yon yor yos yot yra yrb yre yrl yrm yro yrs yrw yry yss ytw yty yua yub yuc yuf yui yuj yuk yul yum yun yup yuq yur yut yuw yuz yva yvt ywa ywg ywn ywr yww yxa yxg yxl yxm yxu yxy yyr yyu za zaa zab zac zad zae zaf zag zah zai zaj zak zam zao zap zaq zar zas zat zav zaw zax zay zaz zbc zbe zbt zbu zbw zca zcd zea zeg zem zga zgr zha zhi zhn zhw zia zik zil zim zin zir ziw ziz zka zkd zkk zkp zku zla zlm zlu zma zmb zmc zmd zme zmf zmg zmh zmi zmj zmk zml zmm zmn zmo zmp zmq zmr zms zmt zmu zmv zmw zmx zmy zmz zna zne zng znk zns zoc zoh zom zoo zoq zor zos zpa zpb zpc zpd zpe zpf zpg zph zpi zpj zpk zpl zpm zpn zpo zpp zpq zpr zps zpt zpu zpv zpw zpx zpy zpz zrn zro zrs zsa zsm zsr zsu zte ztg ztl ztm ztn ztp ztq zts ztt ztu ztx zty zu zua zuh zul zun zuy zyb zyj zyp zza",
  Lepc: "lep",
  Lina: "lab omn",
  Linb: "gmy",
  Lisu: "lis",
  Lyci: "imy xlc",
  Lydi: "xld",
  Mand: "mid myz",
  Mani: "sxo txb xmn",
  Marc: "xzh",
  Maya: "emy",
  Medf: "dmf",
  Merc: "xmr",
  Mlym: "aaf all kev kfh mal mjq mjr mjv ml pcf pcg pkr udg yea",
  Modi: "omr",
  Mong: "bxu drh-CN khk-CN mn-CN mnc mon-CN mvf sjo xng",
  Mroo: "mro",
  Mtei: "omp",
  Mymr: "aio blk bwe ccq csh csj dnu dnv hpo int jkp kht kjp ksu ksw kvq kvt kxf kxk mnw mwt my mya obr omx pce phk pi-MM pli-MM pll pwo pyx rbb rki rmz shn tco tjl tvn ybd yin zkn",
  Narb: "xna",
  Newa: "nwc",
  Nkoo: "nqo",
  Nshu: "zhx",
  Ogam: "pgl xpi",
  Olck: "sat",
  Orkh: "otk",
  Orya: "bdv bfw dso dwk gaq gbj gdb jun juy kxu or ori ory peg rei spv uki xis zrg",
  Osge: "osa",
  Ougr: "oui",
  Pauc: "ctd",
  Pelm: "elx",
  Phli: "pal",
  Phnx: "obm phn xpu",
  Piqd: "tlh",
  Plrd: "hmd ktp lpo sfm ygp yna ysy ywq ywu",
  Prti: "xpr",
  Rjng: "abl",
  Rohg: "rhg",
  Runr: "non nrn sxu",
  Samr: "sam smp",
  Sarb: "xha xhd xsa",
  Saur: "saz",
  Sgnw: "ase",
  Sidt: "xsd",
  Sinh: "pi-LK pli-LK si sin",
  Sogd: "sog",
  Sora: "srb",
  Soyo: "cmg",
  Sund: "osn",
  Syrc: "aii amw bhn bjf cld hrt kqd lhs oar syc syn syr tmr",
  Tagb: "tbk",
  Takr: "hii jna scu",
  Tale: "stu-CN tdd thi",
  Talu: "khb",
  Taml: "bfq ctt cty era iru kfe kfi muv ta tam tcx vaa xua xub xuj",
  Tang: "txg",
  Tavt: "blt soa tyr",
  Telu: "cde gau ggo gon key kfc lmn mju nit ort pcj te tel wbq wsg yeu",
  Teng: "sjn",
  Tfng: "cnu gho nxm shi tda zen zgh",
  Thaa: "div dv",
  Thai: "bzi cbn cog kdt khf kjt kxm lcp lwl lwm mkm mlf mpz mra nyl nyw pht phu pi-TH pli-TH prt pry pww skb sou th tha thm tts ugo urk yno yoy",
  Tibt: "adp adx bfu bkk bo bod bro cgk cna dka dre dz dzl dzo ght goe jda jya kbg kgy khg kjz kkf lbj lkh luk lya muk neh npb ole otb pcr sbu sgt sip spt tgf tsj twm xct xkf zau",
  Tnsa: "nst",
  Toto: "txo",
  Ugar: "uga",
  Vaii: "vai",
  Wcho: "nnp",
  Xpeo: "peo",
  Xsux: "akk hit htx nei oht sux xeb",
  Yiii: "ii iii nos nsd nsf nsv nty smh yig yiv ysd ysn ysp"
};

// src/ws.ts
var KEYMAN = /^keyman:([a-z0-9_]+)$/;
var SYSTEM = /^system:(.*\S.*)$/;
function parseKeyboard(value) {
  const k = KEYMAN.exec(value);
  if (k) return { kind: "keyman", id: k[1] };
  const s = SYSTEM.exec(value);
  if (s) return { kind: "system", id: s[1] };
  return void 0;
}
var RTL_SCRIPTS = /* @__PURE__ */ new Set(["Arab", "Hebr", "Syrc", "Thaa", "Nkoo", "Adlm", "Rohg", "Mand", "Samr"]);
var SCRIPT_FONT = {
  Latn: "Charis SIL",
  Cyrl: "Charis SIL",
  Grek: "Gentium Plus",
  Arab: "Scheherazade New",
  Hebr: "Ezra SIL",
  Ethi: "Abyssinica SIL",
  Deva: "Annapurna SIL",
  Mymr: "Padauk",
  Khmr: "Mondulkiri",
  Taml: "Noto Serif Tamil",
  Telu: "Noto Serif Telugu",
  Knda: "Noto Serif Kannada",
  Mlym: "Noto Serif Malayalam",
  Beng: "Noto Serif Bengali",
  Gujr: "Noto Serif Gujarati",
  Guru: "Noto Serif Gurmukhi",
  Orya: "Noto Sans Oriya",
  Sinh: "Noto Serif Sinhala",
  Thai: "Noto Serif Thai",
  Laoo: "Noto Serif Lao",
  Tibt: "Noto Serif Tibetan",
  Hans: "Noto Serif CJK SC",
  Hant: "Noto Serif CJK TC",
  Jpan: "Noto Serif CJK JP",
  Kore: "Noto Serif CJK KR",
  Armn: "Noto Serif Armenian",
  Geor: "Noto Serif Georgian"
};
var IPA_FONT = "Doulos SIL";
var likely;
function likelyScript(lang, region = "") {
  if (!likely) {
    likely = /* @__PURE__ */ new Map();
    for (const [script, langs] of Object.entries(LIKELY_SCRIPT_DATA)) for (const l2 of langs.split(" ")) likely.set(l2, script);
  }
  const l = lang.toLowerCase();
  return (/^([a-z]{2}|\d{3})$/i.test(region) ? likely.get(`${l}-${region.toUpperCase()}`) : void 0) ?? likely.get(l);
}
function canonicalizeBcp47(tag) {
  const parts = tag.split("-");
  let inSingleton = false;
  let seenScript = false;
  let seenRegion = false;
  let seenVariant = false;
  return parts.map((raw, i) => {
    const low = raw.toLowerCase();
    if (i === 0) {
      if (low === "x") inSingleton = true;
      return low;
    }
    if (inSingleton) return low;
    if (low.length === 1) {
      inSingleton = true;
      return low;
    }
    if (!seenScript && !seenRegion && !seenVariant && /^[a-z]{4}$/.test(low)) {
      seenScript = true;
      return low[0].toUpperCase() + low.slice(1);
    }
    if (!seenRegion && !seenVariant && /^[a-z]{2}$/.test(low)) {
      seenRegion = true;
      return low.toUpperCase();
    }
    if (!seenRegion && !seenVariant && /^\d{3}$/.test(low)) {
      seenRegion = true;
      return low;
    }
    seenVariant = true;
    return low;
  }).join("-");
}
function scriptOfTag(tag) {
  const parts = tag.split("-");
  if (parts[0].toLowerCase() === "x") return void 0;
  for (const p of parts.slice(1)) {
    if (p.toLowerCase() === "x") break;
    if (/^[A-Za-z]{4}$/.test(p)) return p[0].toUpperCase() + p.slice(1).toLowerCase();
  }
  return likelyScript(parts[0], parts[1]);
}
function scriptOf(tag) {
  const parts = tag.toLowerCase().split("-");
  if (parts[0] === "x") return { ipa: false };
  const end = parts.indexOf("x");
  const ipa = parts.slice(1, end < 0 ? void 0 : end).includes("fonipa");
  const script = scriptOfTag(tag);
  return { script: script && /^Qa[ab][a-x]$/i.test(script) ? void 0 : script, ipa };
}
function tagParts(tag) {
  const p = tag.toLowerCase().split("-");
  if (p[0] === "x") return void 0;
  let i = 1;
  const written = /^[a-z]{4}$/.test(p[i] ?? "") ? p[i++] : void 0;
  const region = /^([a-z]{2}|\d{3})$/.test(p[i] ?? "") ? p[i++] : "";
  const script = written ?? likelyScript(p[0], region)?.toLowerCase() ?? "";
  const x = /^(q[a-t][a-z]|mis|mul|und)$/.test(p[0]) ? p.indexOf("x", i) : -1;
  const lang = x < 0 ? p[0] : `${p[0]}-x-${p[x + 1]}`;
  return { lang, script, region, rest: p.slice(i).join("-") };
}
function matchWritingSystem(tag, ids) {
  const list = [...ids];
  const lower = tag.toLowerCase();
  const exact = list.find((id) => id.toLowerCase() === lower);
  if (exact !== void 0) return { id: exact, reason: "exact", nearMisses: [] };
  const t = tagParts(tag);
  if (!t) return { nearMisses: [] };
  const same2 = list.flatMap((id) => {
    const p = tagParts(id);
    return p && p.lang === t.lang ? [{ id, ...p }] : [];
  });
  const fits = same2.filter((c) => c.script === t.script && c.rest === t.rest);
  const implied = fits.find((c) => c.region === t.region);
  if (implied) return { id: implied.id, reason: "implied-script", nearMisses: [] };
  const plain = fits.length > 1 ? fits.filter((c) => !c.region) : fits;
  if (plain.length === 1) return { id: plain[0].id, reason: "region-ignored", nearMisses: [] };
  return { nearMisses: same2.map((c) => c.id).sort() };
}
function entryFor(tag, sources) {
  const own = [];
  const borrowed = [];
  for (const entries of sources) {
    const m = matchWritingSystem(tag, Object.keys(entries));
    if (m.id === void 0) continue;
    const e = entries[m.id];
    if (m.reason !== "region-ignored") own.push(e);
    else borrowed.push({ font: e.font, direction: e.direction, keyboard: e.keyboard });
  }
  const out = {};
  for (const e of [...own, ...borrowed]) {
    out.name ??= e.name;
    out.font ??= e.font;
    out.direction ??= e.direction;
    out.keyboard ??= e.keyboard;
  }
  return out;
}
function resolveWs(entries, tag, hostEntries = {}) {
  const fm = entryFor(tag, [entries, hostEntries]);
  const { script, ipa } = scriptOf(tag);
  let direction = fm.direction === "ltr" || fm.direction === "rtl" ? fm.direction : void 0;
  if (!direction) direction = script ? RTL_SCRIPTS.has(script) ? "rtl" : "ltr" : ipa ? "ltr" : void 0;
  let font = fm.font;
  if (!font) font = ipa ? IPA_FONT : script ? SCRIPT_FONT[script] : void 0;
  const out = { tag };
  if (fm.name) out.name = fm.name;
  if (font) out.font = font;
  if (direction) out.direction = direction;
  if (fm.keyboard) {
    out.keyboard = fm.keyboard;
    const ref = parseKeyboard(fm.keyboard);
    if (ref) out.keyboardRef = ref;
  }
  return out;
}
var scalar = (v) => typeof v === "string" ? v === "" ? void 0 : v : typeof v === "number" || typeof v === "boolean" ? String(v) : void 0;
function wsEntries(frontMatter) {
  const out = {};
  const fm = frontMatter;
  const map = fm && typeof fm === "object" ? fm["writing-systems"] : void 0;
  if (map && typeof map === "object") {
    for (const [tag, p] of Object.entries(map)) {
      if (p && typeof p === "object") {
        const q = p;
        out[tag.toLowerCase()] = {
          name: scalar(q["name"]),
          font: scalar(q["font"]),
          keyboard: scalar(q["keyboard"]),
          direction: scalar(q["direction"])
        };
      }
    }
  }
  return out;
}
function scanKeyboards(lines) {
  const out = [];
  const unq = (v) => {
    v = v.trim();
    return v.startsWith('"') && v.endsWith('"') && v.length > 1 || v.startsWith("'") && v.endsWith("'") && v.length > 1 ? v.slice(1, -1) : v;
  };
  if (!lines.length || !/^---[ \t]*$/.test(stripBom(lines[0]))) return out;
  let inWs = false;
  let childIndent = -1;
  let tag = "";
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) break;
    const raw = stripComment(lines[i]);
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) {
      inWs = /^writing-systems\s*:\s*$/.test(raw);
      childIndent = -1;
      continue;
    }
    if (!inWs) continue;
    if (childIndent < 0) childIndent = indent;
    if (indent === childIndent) {
      const m = /^\s*(?:"([^"]*)"|'([^']*)'|([^:\s][^:]*?))\s*:\s*(.*)$/.exec(raw);
      if (!m) continue;
      tag = m[1] ?? m[2] ?? m[3];
      const flow = /^\{.*\}\s*$/.exec(m[4]);
      if (flow) {
        const k = /(?:^|[{,])\s*keyboard\s*:\s*("[^"]*"|'[^']*'|[^,}]*)/.exec(m[4]);
        if (k && unq(k[1])) out.push({ tag, value: unq(k[1]), line: i + 1 });
      }
    } else if (indent > childIndent) {
      const k = /^\s*keyboard\s*:\s*(.*)$/.exec(raw);
      if (k && unq(k[1])) out.push({ tag, value: unq(k[1]), line: i + 1 });
    }
  }
  return out;
}

// src/locate.ts
import MarkdownIt from "markdown-it";
var NAME = "\\p{L}\\p{M}\\p{N}_";
var VALUE = `"[^"\\n]*(?:\\n(?![ \\t]*\\n)[^"\\n]*)*"|[^\\s"'=<>\`}]+`;
var TOKEN = new RegExp(`(#[${NAME}.:-]+)|(\\.[${NAME}-]+)|([A-Za-z_:][A-Za-z0-9_.:-]*)=(${VALUE})`, "uy");
var SPACE = /[^\S\n]*/y;
function blockAt(text, open) {
  if (text[open] !== "{") return void 0;
  const toks = [];
  let i = open + 1;
  for (; ; ) {
    SPACE.lastIndex = i;
    SPACE.exec(text);
    const start = SPACE.lastIndex;
    if (text[start] === "}") return toks.length ? { open, close: start + 1, toks } : void 0;
    if (toks.length && start === i) return void 0;
    TOKEN.lastIndex = start;
    const m = TOKEN.exec(text);
    if (!m) return void 0;
    i = TOKEN.lastIndex;
    if (m[1]) toks.push({ kind: "id", start, end: i, name: m[1].slice(1) });
    else if (m[2]) toks.push({ kind: "class", start, end: i, name: m[2].slice(1) });
    else {
      const quoted = m[4][0] === '"';
      const vStart = start + m[3].length + 1 + (quoted ? 1 : 0);
      const vEnd = i - (quoted ? 1 : 0);
      toks.push({ kind: "kv", start, end: i, name: m[3], value: text.slice(vStart, vEnd), vStart, vEnd });
    }
  }
}
var { unescapeAll } = new MarkdownIt().utils;
var REFERENCE = /&(?:#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g;
var hasReference = (text) => (text.match(REFERENCE) || []).some((m) => unescapeAll(m) !== m);
var readValue = (value) => value.replace(/[\t\n]/g, " ").replace(REFERENCE, (m) => unescapeAll(m));
var attrPairs = (block) => block.toks.map((t) => t.kind === "kv" ? [t.name, readValue(t.value)] : [t.kind, t.name]);
function attrBlocks(text, at) {
  const pairs = [];
  let end = at;
  for (let block = blockAt(text, end); block; block = blockAt(text, end)) {
    for (const pair of attrPairs(block)) pairs.push(pair);
    end = block.close;
  }
  return end > at ? { pairs, end } : void 0;
}
function lineBlocks(text) {
  if (text.charCodeAt(0) !== 123) return void 0;
  const found = attrBlocks(text, 0);
  return found && !text.slice(found.end).trim() ? found.pairs : void 0;
}
var Region = class {
  constructor(lines, first, end) {
    this.lines = lines;
    this.first = first;
    this.end = end;
    const parts = [];
    let n = 0;
    for (let i = first; i < end && i < lines.length; i++) {
      this.starts.push(n);
      parts.push(lines[i]);
      n += lines[i].length + 1;
    }
    this.text = parts.join("\n");
  }
  lines;
  first;
  end;
  text;
  starts = [];
  /** 1-based file line and 0-based UTF-16 column of an index of the text. */
  at(idx) {
    let k = 0;
    for (let hi = this.starts.length - 1; k < hi; ) {
      const mid = k + hi + 1 >> 1;
      if (this.starts[mid] > idx) hi = mid - 1;
      else k = mid;
    }
    return { line: this.first + k + 1, col: idx - this.starts[k] };
  }
};

// src/positions.ts
function append(segs, start, length) {
  const n = segs.length;
  if (n && start >= 0 && segs[n - 3] >= 0 && segs[n - 2] === segs[n - 1] && segs[n - 3] + segs[n - 2] === start) {
    segs[n - 2] += length;
    segs[n - 1] += length;
  } else segs.push(start, length, length);
}
function truncate(segs, count) {
  let start = -1;
  while (count > 0 && segs.length) {
    const n = segs.length;
    if (segs[n - 1] <= count) {
      start = segs[n - 3];
      count -= segs[n - 1];
      segs.length = n - 3;
    } else {
      segs[n - 1] -= count;
      segs[n - 2] -= count;
      start = segs[n - 3] >= 0 ? segs[n - 3] + segs[n - 2] : -1;
      count = 0;
    }
  }
  return start;
}
function sliceSegments(seg, from, to) {
  const out = [];
  let at = 0;
  for (let i = 0; i < seg.length; i += 3) {
    const [start, size, length] = [seg[i], seg[i + 1], seg[i + 2]];
    const a = Math.max(from, at);
    const b = Math.min(to, at + length);
    if (a < b) {
      if (a === at && b === at + length) out.push(start, size, length);
      else if (size === length) out.push(start < 0 ? -1 : start + a - at, b - a, b - a);
      else out.push(-1, 0, b - a);
    }
    at += length;
  }
  return out;
}
function wrapInlineRule(md, name, wrap2) {
  const rule = md.inline.ruler.__rules__.find((r) => r.name === name);
  if (rule) rule.fn = wrap2(rule.fn);
}
function inlineDest(state, labelEnd, endPos) {
  if (state.src.charCodeAt(labelEnd + 1) !== 40 || state.src.charCodeAt(endPos - 1) !== 41) return void 0;
  let p = labelEnd + 2;
  while (p < endPos) {
    const code = state.src.charCodeAt(p);
    if (code !== 32 && code !== 9 && code !== 10) break;
    p++;
  }
  const res = state.md.helpers.parseLinkDestination(state.src, p, endPos);
  if (!res.ok) return void 0;
  if (state.src.charCodeAt(p) === 60) return [p + 1, res.pos - 1];
  return [p, res.pos];
}
function place(state) {
  let at = -1;
  let used = 0;
  for (const t of state.tokens) {
    if (t.seg || t.at === void 0) continue;
    if (t.type === "text_special") {
      t.seg = [t.at, t.markup.length, t.content.length];
    } else if (t.type === "text") {
      if (t.at !== at) {
        at = t.at;
        used = 0;
      }
      t.seg = [t.at + used, t.content.length, t.content.length];
      used += t.content.length;
    } else if (t.type === "softbreak" || t.type === "hardbreak") {
      t.seg = [state.src.charCodeAt(t.at) === 10 ? t.at : t.at + 1, 1, 1];
    } else if (t.type === "html_inline") {
      t.start = t.at;
      t.end = t.at + t.content.length;
    } else if (t.type === "fwmd_note_ref") {
      const len = t.content ? t.content.length : t.meta?.raw?.length ?? 0;
      t.start = t.at;
      t.end = t.at + len;
    }
  }
}
function join(state) {
  const tokens = state.tokens;
  for (const t of tokens) if (t.type === "text" && !t.content) t.seg = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i].type !== "text" || tokens[i + 1].type !== "text") continue;
    const into = tokens[i].seg || [];
    for (const v of tokens[i + 1].seg || []) into.push(v);
    tokens[i + 1].seg = into;
  }
}
function itemColumns(state) {
  const { line, src } = state;
  const start = state.bMarks[line] + state.tShift[line];
  let pos = start;
  while (src[pos] >= "0" && src[pos] <= "9") pos++;
  pos++;
  const indent = state.sCount[line];
  const after = indent + pos - start;
  let column = after;
  for (; pos < state.eMarks[line]; pos++) {
    if (src[pos] === "	") column += 4 - (column + state.bsCount[line]) % 4;
    else if (src[pos] === " ") column++;
    else break;
  }
  const space = pos >= state.eMarks[line] || column - after > 4 ? 1 : column - after;
  return { indent, content: after + space };
}
var rowTracked = /* @__PURE__ */ new WeakSet();
function trackBlockRows(md) {
  if (rowTracked.has(md)) return;
  rowTracked.add(md);
  const Base = md.block.State;
  class RowState extends Base {
    push(type, tag, nesting) {
      const self = this;
      const t = super.push(type, tag, nesting);
      if (type === "list_item_open") t.meta = itemColumns(self);
      else if (type === "tr_open") {
        self.row = t;
        self.cell = 0;
      } else if (type === "inline" && self.parentType === "table" && self.row?.map) {
        const line = self.row.map[0];
        const lineStart = self.src.lastIndexOf("\n", self.eMarks[line] - 1) + 1;
        t.meta = { row: line, from: self.bMarks[line] + self.tShift[line] - lineStart, cell: self.cell++ };
      }
      return t;
    }
  }
  md.block.State = RowState;
}
var inlineTracked = /* @__PURE__ */ new WeakSet();
function trackPositions(md) {
  trackBlockRows(md);
  if (inlineTracked.has(md)) return;
  inlineTracked.add(md);
  const Base = md.inline.State;
  class PositionState extends Base {
    push(type, tag, nesting) {
      const trimmed = this.trimmedStart;
      const t = super.push(type, tag, nesting);
      t.at = this.pos;
      if (type === "link_open" || type === "span_open") t.labelEnd = this.posMax;
      if (type === "hardbreak" || type === "softbreak") {
        t.start = trimmed >= 0 ? trimmed : this.step;
      }
      return t;
    }
    pushPending() {
      const segs = this.segs;
      this.segs = [];
      this.trimmedStart = -1;
      const t = super.pushPending();
      t.seg = segs;
      return t;
    }
  }
  Object.defineProperty(PositionState.prototype, "pending", {
    get() {
      return this.held;
    },
    set(value) {
      const before = this.held === void 0 ? 0 : this.held.length;
      this.held = value;
      const segs = this.segs || (this.segs = []);
      const added = value.length - before;
      if (added > 0) {
        this.trimmedStart = -1;
        const s = this.step;
        append(segs, this.pos === s || this.pos === s + added ? s : -1, added);
      } else if (added < 0) {
        this.trimmedStart = truncate(segs, -added);
      }
    }
  });
  md.inline.State = PositionState;
  wrapInlineRule(md, "backticks", (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    const t = state.tokens[state.tokens.length - 1];
    if (state.tokens.length > before && t && t.type === "code_inline" && t.at !== void 0) {
      const innerStart = t.at + t.markup.length;
      const innerEnd = state.pos - t.markup.length;
      const inner = state.src.slice(innerStart, innerEnd);
      const padded = /^ (.+) $/.test(inner.replace(/\n/g, " "));
      const cStart = innerStart + (padded ? 1 : 0);
      const cLen = innerEnd - (padded ? 1 : 0) - cStart;
      t.start = start;
      t.end = state.pos;
      t.seg = [cStart, cLen, t.content.length];
    }
    return true;
  });
  wrapInlineRule(md, "autolink", (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    let idx = before;
    while (idx < state.tokens.length && state.tokens[idx].type !== "link_open") idx++;
    const linkOpen = state.tokens[idx];
    if (linkOpen?.type === "link_open" && linkOpen.info === "auto" && linkOpen.at !== void 0) {
      linkOpen.start = linkOpen.at;
      linkOpen.end = state.pos;
      linkOpen.dest = [linkOpen.at + 1, state.pos - 1];
      const textTok = state.tokens[idx + 1];
      if (textTok?.type === "text") {
        textTok.seg = [linkOpen.at + 1, state.pos - 1 - (linkOpen.at + 1), textTok.content.length];
      }
      const closeTok = state.tokens[idx + 2];
      if (closeTok?.type === "link_close") closeTok.end = state.pos;
    }
    return true;
  });
  wrapInlineRule(md, "link", (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    let idx = before;
    while (idx < state.tokens.length && state.tokens[idx].type !== "link_open") idx++;
    const open = state.tokens[idx];
    if (open?.type === "link_open") {
      open.start = start;
      open.end = state.pos;
      if (open.labelEnd !== void 0) open.dest = inlineDest(state, open.labelEnd, state.pos);
    }
    return true;
  });
  wrapInlineRule(md, "image", (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    const img = state.tokens[state.tokens.length - 1];
    if (state.tokens.length > before && img?.type === "image") {
      const labelEnd = start + 2 + img.content.length;
      img.start = start;
      img.end = state.pos;
      img.labelEnd = labelEnd;
      img.dest = inlineDest(state, labelEnd, state.pos);
    }
    return true;
  });
  wrapInlineRule(md, "bracketed-spans", (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    let idx = before;
    while (idx < state.tokens.length && state.tokens[idx].type !== "span_open") idx++;
    const open = state.tokens[idx];
    if (open?.type === "span_open") {
      open.start = start;
      open.end = state.pos;
    }
    return true;
  });
  for (const ruleName of ["newline", "escape"]) {
    wrapInlineRule(md, ruleName, (read) => (state, silent) => {
      if (silent) return read(state, silent);
      const before = state.tokens.length;
      if (!read(state, silent)) return false;
      const t = state.tokens[state.tokens.length - 1];
      if (state.tokens.length > before && t && (t.type === "softbreak" || t.type === "hardbreak")) {
        t.end = state.pos;
      }
      return true;
    });
  }
  md.inline.ruler.before("text", "runs_step", (state, silent) => {
    if (!silent) state.step = state.pos;
    return false;
  });
  md.inline.ruler2.before("balance_pairs", "runs_place", (state) => {
    place(state);
    return false;
  });
  md.inline.ruler2.before("fragments_join", "runs_join", (state) => {
    join(state);
    return false;
  });
}
function checkSegments(children) {
  for (const t of children) {
    if (t.type !== "text" && t.type !== "text_special") continue;
    let total = 0;
    for (let k = 2; t.seg && k < t.seg.length; k += 3) total += t.seg[k];
    if (total !== t.content.length) t.lost = true;
  }
}
var same = (content, source) => content === source || content === "�" && source === "\0";
function alignLine(where, from, content, line) {
  if (!line) return;
  const shift = line.text.trimEnd().length - content.trimEnd().length;
  for (let i = 0; i < content.length; i++) {
    const at = shift + i;
    if (at >= 0 && at < line.text.length && same(content[i], line.text[at])) where[from + i] = line.start + at;
  }
}
function placeLines(content, lines, first, atx) {
  const where = new Int32Array(content.length).fill(-1);
  if (atx) {
    const line = lines[first];
    const m = line && /^(?:[^#[]*\[\^(?:\\.|[^\]\\])*\]:)?[^#]*#+\s*/.exec(line.text);
    if (m) {
      for (let i = 0; i < content.length; i++) {
        if (same(content[i], line.text[m[0].length + i])) where[i] = line.start + m[0].length + i;
      }
    }
    return where;
  }
  let from = 0;
  content.split("\n").forEach((part, i) => {
    alignLine(where, from, part, lines[first + i]);
    from += part.length;
    const next = lines[first + i + 1];
    if (from < content.length && next) where[from] = lines[first + i].start + lines[first + i].text.length;
    from++;
  });
  return where;
}
function cellsOf(text, from) {
  const row = text.slice(from);
  const lead = from + row.length - row.trimStart().length;
  const line = row.trim();
  const cells = [];
  let cell = { text: "", at: [] };
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "|") {
      if (line[i - 1] !== "\\") {
        cells.push(cell);
        cell = { text: "", at: [] };
        continue;
      }
      cell.text = cell.text.slice(0, -1);
      cell.at.pop();
    }
    cell.text += line[i];
    cell.at.push(lead + i);
  }
  cells.push(cell);
  if (cells.length && cells[0].text === "") cells.shift();
  if (cells.length && cells[cells.length - 1].text === "") cells.pop();
  return cells.map((c) => {
    const start = c.text.length - c.text.trimStart().length;
    const t = c.text.trim();
    return { text: t, at: c.at.slice(start, start + t.length) };
  });
}

// src/attrs.ts
function noteRaw(t, raw, seg) {
  const meta = { ...t.meta, fwmdRaw: [...t.meta?.fwmdRaw || [], raw] };
  if (seg && seg.length) meta.fwmdRawSegs = [...t.meta?.fwmdRawSegs || [], seg];
  t.meta = meta;
}
function addAttrs(t, pairs) {
  if (!pairs.length) return;
  const own = new Map(t.attrs || []);
  const added = /* @__PURE__ */ new Map();
  const classes = [];
  for (const [k, v] of pairs) {
    if (k === "class") {
      classes.push(v);
      added.set(k, "");
    } else if (k !== "id" || !added.has(k)) added.set(k, v);
  }
  if (classes.length) added.set("class", [.../* @__PURE__ */ new Set([...classes, ...own.get("class")?.split(" ") || []])].join(" "));
  const out = new Map(own);
  for (const [k, v] of added) if (k === "class" || k === "id" || !own.has(k)) out.set(k, v);
  t.attrs = [...out];
}
var lineText = (state, line) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
function attrLineRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  if (!lineBlocks(lineText(state, startLine))) return false;
  const prior = state.tokens[state.tokens.length - 1];
  const lost = prior?.type === "fwmd_refdef" && prior.map[1] === startLine && !prior.meta.footnote;
  if (!silent && lost && startLine + 1 < endLine && !state.isEmpty(startLine + 1)) return false;
  if (silent) return state.parentType !== "paragraph" || state.sCount[startLine] < state.blkIndent;
  const lines = [];
  const pairs = [];
  let line = startLine;
  for (; line < endLine && state.sCount[line] >= state.blkIndent && state.sCount[line] - state.blkIndent < 4; line++) {
    const found = lineBlocks(lineText(state, line));
    if (!found) break;
    lines.push(lineText(state, line).trimEnd());
    for (const pair of found) pairs.push(pair);
  }
  if (!lines.length) return false;
  const t = state.push("fwmd_attr_line", "", 0);
  t.block = true;
  t.map = [startLine, line];
  t.content = lines.join("\n");
  t.meta = { pairs: lost ? [] : pairs };
  state.line = line;
  return true;
}
var ruleOf = (ruler, name) => ruler.__rules__.find((r) => r.name === name).fn;
function spanBeforeLabel(md, name, bracket) {
  const read = ruleOf(md.inline.ruler, name);
  md.inline.ruler.at(name, (state, silent) => {
    const at = state.pos + bracket;
    if (state.env.references && state.src.charCodeAt(at) === 91 && (!bracket || state.src.charCodeAt(state.pos) === 33)) {
      const after = state.md.helpers.parseLinkLabel(state, at, false) + 1;
      if (after > 0 && after < state.posMax && state.src.charCodeAt(after) === 123 && blockAt(state.src, after)) return false;
    }
    return read(state, silent);
  });
}
function quietSpans(md) {
  const read = ruleOf(md.inline.ruler, "bracketed-spans");
  md.inline.ruler.at("bracketed-spans", (state, silent) => {
    if (silent || state.src.charCodeAt(state.pos) !== 91) return false;
    const after = state.md.helpers.parseLinkLabel(state, state.pos, false) + 1;
    if (after > 0 && after < state.posMax && state.src.charCodeAt(after) === 123 && !blockAt(state.src, after)) return false;
    return read(state, silent);
  });
}
function keepClosers(md) {
  const read = ruleOf(md.inline.ruler, "backticks");
  md.inline.ruler.at("backticks", (state, silent) => {
    const start = state.pos;
    if (!read(state, silent)) return false;
    let length = 1;
    while (state.src.charCodeAt(start + length) === 96) length++;
    if (state.pos > start + length) {
      const known = state.backticks;
      known[length] = Math.max(known[length] || 0, state.pos - length);
    }
    return true;
  });
}
function noteDefinitions(md) {
  const read = ruleOf(md.block.ruler, "reference");
  md.block.ruler.at("reference", (state, startLine, endLine, silent) => {
    if (!read(state, startLine, endLine, silent)) return false;
    if (!silent) {
      const footnote = /^\[\^/.test(state.src.slice(state.bMarks[startLine] + state.tShift[startLine]));
      const t = state.push("fwmd_refdef", "", 0);
      t.map = [startLine, state.line];
      t.meta = { footnote, blankAfter: state.line < state.lineMax && state.isEmpty(state.line) };
    }
    return true;
  });
}
function applyAttrLines(tokens) {
  let pending;
  const give = (t, from) => {
    if (t.hidden) return;
    addAttrs(t, from.pairs);
    const meta = t.meta || {};
    t.meta = { ...meta, fwmdLines: [from.lines, ...meta.fwmdLines || []] };
  };
  const items = [];
  for (const t of tokens) {
    if (t.type === "fwmd_refdef" || t.type === "fwmd_note_open") continue;
    if (t.type === "fwmd_attr_line") {
      pending = t.meta.lost ? void 0 : { pairs: t.meta.pairs, lines: t.map };
    } else if (t.nesting === -1) {
      if (t.type === "list_item_close" && items.length && items[items.length - 1].level === t.level) items.pop();
    } else if (t.type === "list_item_open") {
      if (pending) items.push({ level: t.level, from: pending });
      pending = void 0;
    } else if (t.type !== "inline") {
      const item = items[items.length - 1];
      const own = pending;
      pending = void 0;
      if (t.type === "html_block") continue;
      if (own) give(t, own);
      if (item && t.level === item.level + 1) give(t, item.from);
    }
  }
}
var WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
function wordStart(text) {
  let at = text.length;
  while (at > 0 && text[at - 1] === "`") at--;
  if (at < text.length) return at;
  while (at > 0) {
    const size = /[\uDC00-\uDFFF]/.test(text[at - 1]) && at > 1 ? 2 : 1;
    if (!WORD_CHAR.test(text.slice(at - size, at))) return at < text.length ? at : at - size;
    at -= size;
  }
  return 0;
}
var WRAPPED = /* @__PURE__ */ new Set(["em_close", "strong_close", "s_close"]);
function textPiece(state, of, from, to) {
  const t = new state.Token("text", "", 0);
  t.content = of.content.slice(from, to);
  t.level = of.level;
  if (of.seg) t.seg = sliceSegments(of.seg, from, to);
  return t;
}
function wrap(state, out, from, pairs, raw) {
  const level = out[from].level;
  const open = new state.Token("span_open", "span", 1);
  const close = new state.Token("span_close", "span", -1);
  open.level = close.level = level;
  open.meta = { fwmdBlock: raw };
  addAttrs(open, pairs);
  for (let i = from; i < out.length; i++) out[i].level++;
  out.splice(from, 0, open);
  out.push(close);
}
function attach(state, out, pairs, raw, seg) {
  let i = out.length - 1;
  while (i >= 0 && out[i].type === "text" && !out[i].content) i--;
  const last = out[i];
  if (!last || last.nesting === 1) {
    const dropped = new state.Token("fwmd_dropped", "", 0);
    dropped.hidden = true;
    dropped.level = last ? last.level + 1 : 0;
    dropped.meta = { raw };
    if (seg && seg.length) dropped.seg = seg;
    out.push(dropped);
    return true;
  }
  if (last.type === "html_inline") return false;
  if (last.type === "image" || last.type === "code_inline") {
    addAttrs(last, pairs);
    noteRaw(last, raw, seg);
    return true;
  }
  if (last.type === "softbreak" || last.type === "hardbreak" || last.type === "fwmd_note_ref") {
    wrap(state, out, i, pairs, raw);
    noteRaw(out[i], raw, seg);
    return true;
  }
  if (last.type === "text" || last.type === "text_special") {
    const content = last.content;
    const spaced = content.trimEnd().length;
    const from = spaced < content.length ? spaced : wordStart(content);
    const tail = textPiece(state, last, from, content.length);
    const after = out.splice(i);
    if (from) out.push(textPiece(state, last, 0, from));
    out.push(tail, ...after.slice(1));
    const at = out.indexOf(tail);
    wrap(state, out, at, pairs, raw);
    noteRaw(out[at], raw, seg);
    return true;
  }
  let open = i - 1;
  while (open >= 0 && !(out[open].nesting === 1 && out[open].level === last.level)) open--;
  if (open < 0) return false;
  if (WRAPPED.has(last.type)) {
    wrap(state, out, open, pairs, raw);
    noteRaw(out[open], raw, seg);
  } else {
    addAttrs(out[open], pairs);
    if (out[open].meta?.fwmdBlock) out[open].meta = { ...out[open].meta, fwmdBlock: out[open].meta.fwmdBlock + raw };
    noteRaw(out[open], raw, seg);
  }
  return true;
}
function inlineAttrs(state, children) {
  const out = [];
  for (const child of children) {
    if (child.type !== "text" || !child.content.includes("{")) {
      out.push(child);
      continue;
    }
    const content = child.content;
    let from = 0;
    for (let at = content.indexOf("{"); at >= 0; at = content.indexOf("{", at + 1)) {
      const found = attrBlocks(content, at);
      if (!found) continue;
      if (at > from) out.push(textPiece(state, child, from, at));
      const rawSeg = child.seg ? sliceSegments(child.seg, at, found.end) : void 0;
      from = attach(state, out, found.pairs, content.slice(at, found.end), rawSeg) ? found.end : at;
      at = found.end - 1;
    }
    if (!from) out.push(child);
    else if (from < content.length) out.push(textPiece(state, child, from, content.length));
  }
  return out;
}
function headingAttrs(state, heading, inline) {
  const children = inline.children;
  let i = children.length - 1;
  while (i >= 0 && children[i].type === "text" && !children[i].content) i--;
  const last = children[i];
  if (!last || last.type !== "text" || !last.content.endsWith("}")) return;
  for (let at = last.content.indexOf("{"); at >= 0; at = last.content.indexOf("{", at + 1)) {
    if (!/\s/.test(last.content.charAt(at - 1))) continue;
    const found = attrBlocks(last.content, at);
    if (!found) continue;
    if (found.end !== last.content.length) {
      at = found.end - 1;
      continue;
    }
    addAttrs(heading, found.pairs);
    noteRaw(heading, last.content.slice(at));
    children[i] = textPiece(state, last, 0, last.content.slice(0, at).trimEnd().length);
    return;
  }
}
function fenceAttrs(t) {
  const info = t.info.trimEnd();
  if (!info.endsWith("}")) return;
  for (let at = info.indexOf("{"); at >= 0; at = info.indexOf("{", at + 1)) {
    const found = attrBlocks(info, at);
    if (!found) continue;
    if (found.end !== info.length) {
      at = found.end - 1;
      continue;
    }
    addAttrs(t, found.pairs.map(([k, v]) => [k, v.replace(/\\([!-/:-@[-`{-~])/g, "$1")]));
    t.info = info.slice(0, at).trimEnd();
    return;
  }
}
function markLostLines(tokens) {
  let line;
  for (const t of tokens) {
    if (t.type === "fwmd_attr_line") line = t;
    else if (t.type === "fwmd_refdef") {
      if (line && t.meta.blankAfter) line.meta.lost = true;
    } else if (t.type === "fwmd_note_open") {
      if (line) line.meta.lost = true;
      line = void 0;
    } else if (t.nesting !== -1 && t.type !== "inline") line = void 0;
  }
}
function textAttrs(state) {
  const tokens = state.tokens;
  markLostLines(tokens);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "fence") {
      fenceAttrs(t);
      if (state.md.utils.unescapeAll(t.info).trim().split(/\s+/)[0] === "gloss") addAttrs(t, [["class", "gloss"]]);
    } else if (t.type === "inline" && t.children && t.content.includes("{")) {
      if (tokens[i - 1]?.type === "heading_open") headingAttrs(state, tokens[i - 1], t);
      t.children = inlineAttrs(state, t.children);
    }
  }
}
function attrsOnPre(md) {
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const attrs = token.attrs;
    if (!attrs) return fence(tokens, idx, options, env, self);
    token.attrs = null;
    const html = fence(tokens, idx, options, env, self);
    token.attrs = attrs;
    return html.replace(/^<pre(?=[ >])/, () => `<pre${self.renderAttrs(token)}`);
  };
}
var headings = /* @__PURE__ */ new WeakSet();
var ATTRIBUTED = /[\])`*_~>}]/;
function bracesRule(state, silent) {
  if (state.src.charCodeAt(state.pos) !== 123) return false;
  const block = blockAt(state.src, state.pos);
  if (!block || block.close > state.posMax) return false;
  const before = state.src.charAt(state.pos - 1);
  const ends = headings.has(state.tokens) && /\s/.test(before) && !!attrBlocks(state.src.trimEnd(), state.pos);
  if (!ATTRIBUTED.test(before) && !ends) return false;
  if (!silent) state.pending += state.src.slice(state.pos, block.close);
  state.pos = block.close;
  return true;
}
function attrSyntax(md) {
  md.inline.ruler.after("text", "fwmd_braces", bracesRule);
  quietSpans(md);
  keepClosers(md);
  spanBeforeLabel(md, "link", 0);
  spanBeforeLabel(md, "image", 1);
  md.core.ruler.before("inline", "fwmd_headings", (state) => {
    for (let i = 1; i < state.tokens.length; i++) {
      const t = state.tokens[i];
      if (t.type === "inline" && state.tokens[i - 1].type === "heading_open") headings.add(t.children ||= []);
    }
  });
  md.block.ruler.before("table", "fwmd_attr_line", attrLineRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  noteDefinitions(md);
  md.core.ruler.after("inline", "fwmd_attrs", textAttrs);
  md.renderer.rules.fwmd_attr_line = md.renderer.rules.fwmd_refdef = () => "";
  attrsOnPre(md);
}

// src/notes.ts
function noteLabelEnd(src, at, max) {
  if (src.charCodeAt(at) !== 91 || src.charCodeAt(at + 1) !== 94) return -1;
  let visible = false;
  for (let i = at + 2; i < max; i++) {
    const c = src[i];
    if (c === "]") return visible ? i : -1;
    if (c === "[" || c === "\n") return -1;
    if (c === "\\") i++;
    if (c !== " " && c !== "	") visible = true;
  }
  return -1;
}
var noteKey = (md, label) => "^" + md.utils.normalizeReference(label.slice(1).normalize("NFC")).normalize("NFC");
function indentFirstLine(state, line, from, indent) {
  const read = state.getLines;
  state.getLines = (begin, end, strip, keepLastLF) => {
    if (begin !== line || end <= begin || state.bMarks[line] !== from) {
      return read.call(state, begin, end, strip, keepLastLF);
    }
    const last = state.eMarks[line] + (line + 1 < end || keepLastLF ? 1 : 0);
    let pos = from;
    let column = indent;
    for (; pos < last && column < strip; pos++) {
      const c = state.src.charCodeAt(pos);
      if (c === 9) column += 4 - (column + state.bsCount[line]) % 4;
      else if (c === 32 || pos - from < state.tShift[line]) column++;
      else break;
    }
    const first = " ".repeat(Math.max(0, column - strip)) + state.src.slice(pos, last);
    return first + read.call(state, begin + 1, end, strip, keepLastLF);
  };
  return () => {
    state.getLines = read;
  };
}
var shortened = /* @__PURE__ */ new WeakMap();
function keepLineEnds(state) {
  let ends = shortened.get(state);
  if (!ends) shortened.set(state, ends = []);
  const from = ends.length;
  return () => {
    for (const [line, end] of ends.splice(from).reverse()) state.eMarks[line] = end;
  };
}
function definitionRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  const close = noteLabelEnd(state.src, start, max);
  if (close < 0 || state.src[close + 1] !== ":") return false;
  if (state.level >= state.md.options.maxNesting * 0.8) return false;
  if (silent) return true;
  const label = noteKey(state.md, state.src.slice(start + 1, close));
  const env = state.env;
  (env.fwmdNotes || (env.fwmdNotes = {}))[label] = true;
  const after = close + 2;
  const { blkIndent, listIndent, parentType, tight } = state;
  const bMark = state.bMarks[startLine];
  const tShift = state.tShift[startLine];
  const sCount = state.sCount[startLine];
  const bsCount = state.bsCount[startLine];
  const tab = (at) => 4 - (at + bsCount) % 4;
  let column = sCount;
  for (let i = start; i < after; i++) column += state.src.charCodeAt(i) === 9 ? tab(column) : 1;
  let pos = after;
  let offset = column;
  for (; pos < max; pos++) {
    const c = state.src.charCodeAt(pos);
    if (c === 9) offset += tab(offset);
    else if (c === 32) offset++;
    else break;
  }
  const indent = blkIndent + 4;
  state.bMarks[startLine] = after;
  state.tShift[startLine] = pos - after;
  state.sCount[startLine] = indent + offset - column;
  state.bsCount[startLine] = ((column + bsCount - indent) % 4 + 4) % 4;
  state.blkIndent = indent;
  state.listIndent = -1;
  state.parentType = "fwmd_note";
  const restoreLines = indentFirstLine(state, startLine, after, indent);
  const open = state.push("fwmd_note_open", "div", 1);
  open.meta = { label };
  state.md.block.tokenize(state, startLine, endLine);
  open.map = [startLine, state.line];
  const last = state.line - 1;
  if (last > startLine && state.isEmpty(last)) {
    shortened.get(state)?.push([last, state.eMarks[last]]);
    state.eMarks[last] = state.bMarks[last] + state.tShift[last] + 1;
  }
  state.push("fwmd_note_close", "div", -1);
  restoreLines();
  state.bsCount[startLine] = bsCount;
  state.bMarks[startLine] = bMark;
  state.tShift[startLine] = tShift;
  state.sCount[startLine] = sCount;
  state.blkIndent = blkIndent;
  state.listIndent = listIndent;
  state.parentType = parentType;
  state.tight = tight;
  return true;
}
var owners = /* @__PURE__ */ new WeakMap();
function noteOwners(state) {
  const inside = [];
  for (const t of state.tokens) {
    if (t.type === "fwmd_note_open") inside.push(t.meta.label);
    else if (t.type === "fwmd_note_close") inside.pop();
    else if (inside.length && t.type === "inline" && t.children) owners.set(t.children, inside[inside.length - 1]);
  }
}
function referenceRule(state, silent) {
  const notes = state.env.fwmdNotes;
  if (!notes) return false;
  const bang = state.src.charCodeAt(state.pos) === 33;
  const at = bang ? state.pos + 1 : state.pos;
  const close = noteLabelEnd(state.src, at, state.posMax);
  if (close < 0) return false;
  const label = noteKey(state.md, state.src.slice(at + 1, close));
  if (!Object.prototype.hasOwnProperty.call(notes, label) || owners.get(state.tokens) === label) return false;
  if (silent || bang) {
    if (!silent) state.pending += "!";
    state.pos++;
    return true;
  }
  state.push("fwmd_note_ref", "", 0).meta = { label, raw: state.src.slice(at, close + 1) };
  state.pos = close + 1;
  return true;
}
function nestedReferences(state) {
  const inside = [];
  for (const t of state.tokens) {
    if (t.type === "fwmd_note_open") inside.push(t.meta.label);
    else if (t.type === "fwmd_note_close") inside.pop();
    else if (inside.length && t.type === "inline" && t.children) resolve(t.children, inside[inside.length - 1]);
  }
}
function resolve(children, note) {
  for (const c of children) {
    if (c.children) resolve(c.children, note);
    if (c.type !== "fwmd_note_ref") continue;
    const meta = c.meta;
    if (meta.label !== note) meta.dropped = true;
    else {
      c.type = "text";
      c.content = meta.raw;
      c.meta = null;
      if (c.at !== void 0) c.seg = [c.at, meta.raw.length, meta.raw.length];
    }
  }
}
function noteSyntax(md) {
  md.block.ruler.before("table", "fwmd_note_def", definitionRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.inline.ruler.before("link", "fwmd_note_ref", referenceRule);
  md.core.ruler.before("inline", "fwmd_note_owners", noteOwners);
  try {
    md.core.ruler.after("fwmd_attrs", "fwmd_nested_notes", nestedReferences);
  } catch {
    md.core.ruler.after("inline", "fwmd_nested_notes", nestedReferences);
  }
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const prefixOf = (tok) => {
    const p = tok.meta?.idPrefix;
    return p ? esc(p) : "";
  };
  const rules = md.renderer.rules;
  rules.fwmd_note_open = rules.fwmd_note_close = () => "";
  rules.fwmd_note_ref = (tokens, i) => {
    const { n, body, dropped } = tokens[i].meta;
    if (dropped || !n) return "";
    const prefix = prefixOf(tokens[i]);
    const id = body ? ` id="${prefix}fnref${n}"` : "";
    return `<a href="#${prefix}fn${n}" class="footnote-ref"${id} role="doc-noteref"><sup>${n}</sup></a>`;
  };
  rules.fwmd_notes_open = (tokens, i) => `<section id="${prefixOf(tokens[i])}footnotes" class="footnotes footnotes-end-of-document" role="doc-endnotes">
<hr>
<ol>
`;
  rules.fwmd_notes_close = () => "</ol>\n</section>\n";
  rules.fwmd_note_item_open = (tokens, i) => `<li id="${prefixOf(tokens[i])}fn${tokens[i].meta.n}">
`;
  rules.fwmd_note_item_close = () => "</li>\n";
  rules.fwmd_note_back = (tokens, i) => `<a href="#${prefixOf(tokens[i])}fnref${tokens[i].meta.n}" class="footnote-back" role="doc-backlink">↩︎</a>`;
}

// src/plugin.ts
function normalizeWsMap(map) {
  if (!map) return void 0;
  const out = {};
  for (const [k, v] of Object.entries(map)) out[k.toLowerCase()] = v;
  return out;
}
function resolveDirFont(ctx, tag) {
  const r = resolveWs(ctx.ws, tag, ctx.hostWs);
  return { dir: r.direction, font: r.font };
}
function str(v) {
  return typeof v === "string" && v !== "" ? v : void 0;
}
function readMeta(meta, offset = 0) {
  const ctx = { ws: {}, offset };
  if (!meta) return ctx;
  ctx.vernacular = str(meta["vernacular"]);
  ctx.analysis = str(meta["analysis"]);
  ctx.version = str(meta["fwmd"]);
  ctx.ws = wsEntries(meta);
  return ctx;
}
var cssFont = (s) => s.replace(/[\u0000-\u001f\u007f'"\\;<>&{}]/g, "");
var FALLBACK = {
  tx: "vernacular",
  mb: "vernacular",
  lc: "vernacular",
  ge: "analysis",
  ps: "analysis",
  wg: "analysis",
  wc: "analysis",
  ft: "analysis",
  lt: "analysis",
  nt: "analysis"
};
function tierTag(ctx, t) {
  if (t.invalid) return void 0;
  const kind = FALLBACK[t.marker];
  return t.tag || (kind ? ctx[kind] : void 0);
}
var OPEN = /^(:{3,})\s*(?:\{(.*)\}|([^\s{}:](?:[^\s{}]|(?<=[\])])\{)*))\s*$/;
var CLOSER = /^[ \t>]*:{3,}[ \t]*$/;
var quoteMarks = (text) => text.split(">").length - 1;
var states = /* @__PURE__ */ new WeakMap();
function divsOf(state) {
  let divs = states.get(state);
  if (!divs) {
    divs = { open: [], closers: [], quotes: [], colons: [], found: /* @__PURE__ */ new Map() };
    const lines = state.src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!CLOSER.test(lines[i])) continue;
      divs.closers.push(i);
      divs.quotes[i] = quoteMarks(lines[i]);
      divs.colons[i] = lines[i].lastIndexOf(":") - lines[i].indexOf(":") + 1;
    }
    states.set(state, divs);
  }
  return divs;
}
function closedBy(state, { open, quotes, colons: lengths }, line) {
  if (!open.length || quotes[line] === void 0) return -1;
  const colons = lengths[line];
  if (colons < open[open.length - 1].min) return -1;
  for (let k = open.length - 1; k >= 0; k--) {
    const { len, col, quotes: around } = open[k];
    if (colons < len) continue;
    const rel = state.sCount[line] - col;
    if (quotes[line] === around && rel >= 0 && rel < 4) return k;
    if (quotes[line] < around || quotes[line] === around && rel < 0) return -1;
  }
  return -1;
}
function beforeCloser(state, startLine, endLine) {
  const divs = states.get(state);
  const top = divs?.open[divs.open.length - 1];
  if (!top) return endLine;
  if (top.next === void 0 || top.next <= startLine) {
    const { closers } = divs;
    let low = 0;
    for (let high = closers.length; low < high; ) {
      const mid = low + high >> 1;
      if (closers[mid] > startLine) high = mid;
      else low = mid + 1;
    }
    while (low < closers.length && closedBy(state, divs, closers[low]) < 0) low++;
    top.next = low < closers.length ? closers[low] : Infinity;
  }
  return Math.min(top.next, endLine);
}
function closeRule(state, startLine, endLine, silent) {
  const divs = states.get(state);
  const k = divs ? closedBy(state, divs, startLine) : -1;
  if (k < 0) return false;
  if (silent) return true;
  const top = divs.open[divs.open.length - 1];
  top.end = startLine;
  top.own = k === divs.open.length - 1;
  top.inside = state.level !== top.level || state.blkIndent !== top.col;
  state.line = endLine;
  return true;
}
var HTML_NAMES = "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
var ATTRIBUTE = `(?:[ \\t]+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:[ \\t]*=[ \\t]*(?:[^"'=<>\`\\x00-\\x20]+|'[^']*'|"[^"]*"))?)`;
var BLANK_END = /^$/;
var HTML_BLOCKS = [
  [/^<(script|pre|style|textarea)(?=(\s|>|$))/i, /<\/(script|pre|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Za-z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [new RegExp(`^</?(${HTML_NAMES})(?=(\\s|/?>|$))`, "i"), BLANK_END],
  [new RegExp(`^(?:<[A-Za-z][A-Za-z0-9\\-]*${ATTRIBUTE}*[ \\t]*/?>|</[A-Za-z][A-Za-z0-9\\-]*[ \\t]*>)\\s*$`), BLANK_END]
];
var htmlBlock = (text, inParagraph) => text[0] !== "<" ? -1 : HTML_BLOCKS.findIndex(([start], i) => (!inParagraph || i < HTML_BLOCKS.length - 1) && start.test(text));
function divRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const m = OPEN.exec(lineText(state, startLine));
  if (!m) return false;
  if (state.level >= state.md.options.maxNesting * 0.8) return false;
  if (silent) return true;
  const len = m[1].length;
  const open = state.push("div_open", "div", 1);
  open.block = true;
  const text = lineText(state, startLine);
  const attrsList = m[2] !== void 0 ? attrBlocks(text, text.indexOf("{"))?.pairs || [] : [["class", m[3]]];
  for (const [k, v] of attrsList) {
    if (k === "class") open.attrJoin(k, v);
    else if (k !== "id" || open.attrGet("id") === null) open.attrSet(k, v);
  }
  const oldParent = state.parentType;
  const oldLine = state.lineMax;
  const divs = divsOf(state);
  const around = divs.open[divs.open.length - 1];
  const lineStart = state.src.lastIndexOf("\n", state.bMarks[startLine] - 1) + 1;
  const div = {
    len,
    min: Math.min(len, around ? around.min : len),
    col: state.blkIndent,
    level: state.level,
    quotes: quoteMarks(state.src.slice(lineStart, state.bMarks[startLine] + state.tShift[startLine]))
  };
  const same2 = !!around && around.len === div.len && around.col === div.col && around.quotes === div.quotes;
  const tokens = state.tokens.length;
  const parse = (end2, next2) => {
    state.parentType = "div";
    state.lineMax = end2;
    state.line = startLine + 1;
    div.next = next2;
    state.md.block.tokenize(state, startLine + 1, end2);
  };
  const known = divs.found.get(startLine);
  let end = known && known.col === state.blkIndent ? Math.min(known.end, endLine) : void 0;
  let closed = end !== void 0 && known.closed && known.end === end;
  divs.open.push(div);
  if (end === void 0) {
    const restoreLines = keepLineEnds(state);
    parse(endLine, same2 ? around.next : void 0);
    end = div.end;
    closed = !!div.own;
    if (div.inside) {
      state.tokens.length = tokens;
      restoreLines();
      parse(end);
    }
    divs.found.set(startLine, { end: end ?? endLine, closed, col: state.blkIndent });
  } else parse(end, same2 ? around.next : void 0);
  divs.open.pop();
  const next = end === void 0 ? Math.min(state.line, endLine) : state.line < end ? state.line : closed ? end + 1 : end;
  open.meta = { fence: len, closed };
  open.map = [startLine, next];
  state.lineMax = oldLine;
  state.parentType = oldParent;
  const close = state.push("div_close", "div", -1);
  close.block = true;
  state.line = next;
  return true;
}
var htmlSeen = /* @__PURE__ */ new WeakMap();
var LIST_MARK = /(?:[-+*]|\d{1,9}[.)])[ \t]+/y;
function hasOpener(text) {
  if (!text.includes(":::")) return false;
  let i = 0;
  for (; ; ) {
    while (text[i] === " " || text[i] === "	" || text[i] === ">") i++;
    LIST_MARK.lastIndex = i;
    if (!LIST_MARK.test(text)) break;
    i = LIST_MARK.lastIndex;
  }
  return OPEN.test(text.slice(i));
}
var inTable = (state) => state.parentType === "table";
function hiddenOpenersRule(state, startLine, endLine, silent) {
  if (state.md.options.html || state.sCount[startLine] - state.blkIndent >= 4) return false;
  const h = htmlBlock(lineText(state, startLine), silent && !inTable(state));
  if (h < 0) return false;
  let seen = htmlSeen.get(state);
  if (!seen) {
    const openers = [];
    const lines = state.src.split("\n");
    for (let i = 0; i < lines.length; i++) if (hasOpener(lines[i])) openers.push(i);
    htmlSeen.set(state, seen = { openers, none: [] });
  }
  const lastOpener = seen.openers[seen.openers.length - 1];
  if (lastOpener === void 0 || lastOpener <= startLine || startLine < (seen.none[h] || 0)) return false;
  const end = HTML_BLOCKS[h][1];
  let next = startLine + 1;
  let opener = false;
  if (!end.test(lineText(state, startLine))) {
    for (const stop = beforeCloser(state, startLine, endLine); next < stop; next++) {
      const text = lineText(state, next);
      if (state.sCount[next] < state.blkIndent && (end === BLANK_END || text !== "")) break;
      if (end.test(text)) {
        if (text !== "") next++;
        break;
      }
      if (hasOpener(text)) opener = true;
    }
  }
  if (!opener) {
    seen.none[h] = next;
    return false;
  }
  if (silent) return true;
  const open = state.push("paragraph_open", "p", 1);
  open.map = [startLine, next];
  const inline = state.push("inline", "", 0);
  inline.content = state.getLines(startLine, next, state.blkIndent, false).trim();
  inline.map = [startLine, next];
  inline.children = [];
  state.push("paragraph_close", "p", -1);
  state.line = next;
  return true;
}
function resolveToken(ctx, tok, canonicalizeLang = false) {
  const cls = (tok.attrGet("class") || "").split(/\s+/).filter(Boolean);
  const hasV = cls.includes("v");
  const hasA = cls.includes("a");
  let tag = tok.attrGet("lang");
  const drop = (c) => {
    const rest = cls.filter((x) => x !== c);
    tok.attrs = (tok.attrs || []).filter((a) => a[0] !== "class");
    if (rest.length) tok.attrPush(["class", rest.join(" ")]);
  };
  if ((hasV || hasA) && tag) return;
  if (hasV && hasA) return;
  if (hasV) {
    if (!ctx.vernacular) return;
    tag = ctx.vernacular;
    drop("v");
  } else if (hasA) {
    if (!ctx.analysis) return;
    tag = ctx.analysis;
    drop("a");
  }
  if (!tag || !validTag(tag)) return;
  tok.attrSet("lang", canonicalizeLang ? canonicalizeBcp47(tag) : tag);
  const { dir, font } = resolveDirFont(ctx, tag);
  if (dir && tok.attrGet("dir") === null) tok.attrSet("dir", dir);
  if (font) {
    const prior = tok.attrGet("style");
    tok.attrSet("style", `font-family: '${cssFont(font)}'` + (prior ? "; " + prior : ""));
  }
}
var RESOLVED = /* @__PURE__ */ new Set(["paragraph_open", "bullet_list_open", "ordered_list_open", "blockquote_open", "hr"]);
var resolvable = (t) => t.type === "div_open" || RESOLVED.has(t.type) && !!t.meta?.fwmdLines;
var hasClass = (t, c) => (t.attrGet("class") || "").split(/\s+/).includes(c);
var isGloss = (t) => t.type === "fence" && hasClass(t, "gloss");
function letter(i) {
  let s = "";
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(97 + r) + s;
    i = (i - r - 1) / 26;
  }
  return s;
}
function frontMatterRule(state) {
  const src = stripBom(state.src);
  state.src = src;
  const env = state.env;
  const callerHostWs = normalizeWsMap(env.fwmd?.hostWs);
  const { meta, body, lines } = splitFrontMatter(src);
  const ctx = meta ? readMeta(meta, lines) : { ws: {}, offset: 0 };
  if (callerHostWs) ctx.hostWs = callerHostWs;
  if (meta) state.src = body;
  env.fwmd = ctx;
}
var isTableTag = (state, line) => state.md.options.html && inTable(state) && state.sCount[line] - state.blkIndent < 4 && htmlBlock(lineText(state, line), false) === HTML_BLOCKS.length - 1;
function endBeforeCloser(md, name, first, alt) {
  const read = ruleOf(md.block.ruler, name);
  const isHtml = name === "html_block";
  md.block.ruler.at(name, (state, startLine, endLine, silent) => {
    const ch = state.src[state.bMarks[startLine] + state.tShift[startLine]];
    const opens = !silent && first.includes(ch);
    if (read(state, startLine, opens ? beforeCloser(state, startLine, endLine) : endLine, silent)) return true;
    return isHtml && silent && ch === "<" && isTableTag(state, startLine);
  }, { alt });
}
function fwmdSyntax(md) {
  md.use(import_markdown_it_bracketed_spans.default);
  attrSyntax(md);
  md.block.ruler.before("fence", "fwmd_div", divRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.block.ruler.before("table", "fwmd_div_close", closeRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  endBeforeCloser(md, "fence", "`~", ["paragraph", "reference", "blockquote", "list"]);
  endBeforeCloser(md, "html_block", "<", ["paragraph", "reference", "blockquote"]);
  md.block.ruler.before("paragraph", "fwmd_hidden_openers", hiddenOpenersRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.core.ruler.before("normalize", "fwmd_front_matter", frontMatterRule);
}

// src/cut.ts
var LOOK_BACK = 1e3;
var BLANK = /^[ \t]*$/;
var INDENTED = /^[ \t]/;
var LIST_ITEM = /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
var MARKER = /^(?:[ \t>]+|(?:[-+*]|\d{1,9}[.)])[ \t]+|\[(?:\\.|[^\\\][])*\]:[ \t]*)/;
var PASSED = /^[ \t>]*(?::{3,}[ \t]*)?$/;
function isAttrLine(line) {
  let rest = line;
  for (let m = MARKER.exec(rest); m; m = MARKER.exec(rest)) rest = rest.slice(m[0].length);
  return !!lineBlocks(rest.trimEnd());
}
function canCutBefore(line, lineAt) {
  const read = (n) => {
    const text = lineAt(n);
    if (text === void 0) return void 0;
    return (n === 1 ? text.replace(/^\uFEFF/, "") : text).replace(/\r$/, "");
  };
  const here = read(line);
  if (here === void 0) return "no";
  if (line <= 1) return "yes";
  if (BLANK.test(here) || INDENTED.test(here)) return "no";
  const before = read(line - 1);
  if (before === void 0) return "need-earlier-lines";
  if (!BLANK.test(before)) return "no";
  let list = LIST_ITEM.test(here);
  let attrs = true;
  let last = true;
  let unsure = false;
  let held = false;
  for (let n = line - 2; n >= 1; n--) {
    if (line - n > LOOK_BACK) return "no";
    const text = read(n);
    if (text === void 0) return "need-earlier-lines";
    if (BLANK.test(text)) continue;
    const previous = n === 1 ? "" : read(n - 1);
    if (previous === void 0) return "need-earlier-lines";
    const first = BLANK.test(previous);
    if (list) {
      if (LIST_ITEM.test(text)) return "no";
      if (first && !INDENTED.test(text)) list = false;
    }
    if (attrs) {
      const marks = isAttrLine(text);
      if (last && !PASSED.test(text)) {
        if (marks) return "no";
        last = false;
      }
      held = held || marks;
      unsure = unsure || text.includes("]:");
      if (first) {
        if (!last && !unsure && !INDENTED.test(text)) attrs = false;
        else if (!last && held) return "no";
        last = true;
        unsure = held = false;
      }
    }
    if (!list && !attrs) return "yes";
  }
  return "yes";
}
var UNSAFE_EDIT = /[\x00-\x1f\x7f]|[^\S ]|[\\<>{}[\]()"`'~:=+\-*_#|?!/^]/;
var UNSAFE_START = /[\s>`~#\-+*_=:{}[\]<|\\"'().!?]/;
var UNSAFE_LINE = /\||<\/|-->|\?>|\]\]>|]:/;
var MAX_REF_LABEL_SCAN = 2001;
var isSpaceOrTab = (c) => c === 32 || c === 9;
var isDigit = (c) => c >= 48 && c <= 57;
var isLineBreak = (c) => c === 10 || c === 13;
function firstNonSpaceOf(text, lineStart, lineEnd) {
  let i = lineStart;
  while (i < lineEnd && isSpaceOrTab(text.charCodeAt(i))) i++;
  return i;
}
function contentStartOf(text, lineStart, lineEnd) {
  let i = lineStart;
  for (; ; ) {
    while (i < lineEnd && isSpaceOrTab(text.charCodeAt(i))) i++;
    if (i >= lineEnd) return lineEnd;
    const c = text.charCodeAt(i);
    if (c === 62) {
      i++;
      continue;
    }
    if (c === 45 || c === 43 || c === 42) {
      if (i + 1 < lineEnd && isSpaceOrTab(text.charCodeAt(i + 1))) {
        i += 2;
        continue;
      }
      break;
    }
    if (isDigit(c)) {
      let j = i;
      while (j < lineEnd && j - i < 9 && isDigit(text.charCodeAt(j))) j++;
      if (j < lineEnd && (text.charCodeAt(j) === 46 || text.charCodeAt(j) === 41) && j + 1 < lineEnd && isSpaceOrTab(text.charCodeAt(j + 1))) {
        i = j + 2;
        continue;
      }
      break;
    }
    break;
  }
  return i;
}
function lineBefore(text, lineStart, bodyFrom) {
  if (lineStart <= bodyFrom) return void 0;
  let end = lineStart - 1;
  if (text.charCodeAt(end) === 10 && end > bodyFrom && text.charCodeAt(end - 1) === 13) end--;
  let start = end;
  while (start > bodyFrom && !isLineBreak(text.charCodeAt(start - 1))) start--;
  return [start, end];
}
function canSkipFindCuts(prevText, nextText, at) {
  const offset = at?.offset ?? 0;
  const bodyStart = at?.bodyStart ?? 0;
  if (offset < bodyStart) return false;
  if (prevText === nextText) return true;
  const bodyFrom = offset === 0 && prevText.charCodeAt(0) === 65279 ? 1 : 0;
  const max = Math.min(prevText.length, nextText.length);
  let p = 0;
  while (p < max && prevText.charCodeAt(p) === nextText.charCodeAt(p)) p++;
  if (offset === 0 && p === 0) return false;
  let q = 0;
  while (q < max - p && prevText.charCodeAt(prevText.length - 1 - q) === nextText.charCodeAt(nextText.length - 1 - q)) {
    q++;
  }
  const oldTo = prevText.length - q;
  const newTo = nextText.length - q;
  if (UNSAFE_EDIT.test(prevText.slice(p, oldTo)) || UNSAFE_EDIT.test(nextText.slice(p, newTo))) return false;
  let lineStart = p;
  while (lineStart > bodyFrom && !isLineBreak(prevText.charCodeAt(lineStart - 1))) lineStart--;
  let oldLineEnd = oldTo;
  while (oldLineEnd < prevText.length && !isLineBreak(prevText.charCodeAt(oldLineEnd))) oldLineEnd++;
  if (p > lineStart && prevText.charCodeAt(p - 1) === 92) return false;
  const cs = contentStartOf(prevText, lineStart, oldLineEnd);
  if (cs >= oldLineEnd || p <= cs) return false;
  const lead = prevText.charAt(cs);
  if (UNSAFE_START.test(lead)) return false;
  if (isDigit(lead.charCodeAt(0))) {
    let k = cs;
    while (k < oldLineEnd && isDigit(prevText.charCodeAt(k))) k++;
    if (k >= oldLineEnd || p <= k) return false;
    const after = prevText.charCodeAt(k);
    if (after === 46 || after === 41) return false;
  }
  const newLineEnd = oldLineEnd + (nextText.length - prevText.length);
  if (UNSAFE_LINE.test(prevText.slice(cs, oldLineEnd)) || UNSAFE_LINE.test(nextText.slice(cs, newLineEnd))) {
    return false;
  }
  for (let i = cs; i < p; i++) {
    const ch = prevText.charCodeAt(i);
    if (ch === 34 || ch === 39 || ch === 41) return false;
  }
  let prev = lineBefore(prevText, lineStart, bodyFrom);
  if (prev !== void 0) {
    const close = prevText.indexOf("]:", prev[0]);
    if (close >= 0 && close < prev[1]) return false;
  }
  let labelChars = 0;
  while (prev !== void 0 && labelChars <= MAX_REF_LABEL_SCAN) {
    const [ps, pe] = prev;
    const fns = firstNonSpaceOf(prevText, ps, pe);
    if (fns >= pe) break;
    let pcs = contentStartOf(prevText, ps, pe);
    while (pcs + 1 < pe && prevText.charCodeAt(pcs) === 91 && prevText.charCodeAt(pcs + 1) === 94) {
      const noteClose = prevText.indexOf("]:", pcs + 2);
      if (noteClose < 0 || noteClose >= pe || prevText.indexOf("]", pcs + 2) !== noteClose) break;
      pcs = contentStartOf(prevText, noteClose + 2, pe);
    }
    if (pcs < pe && prevText.charCodeAt(pcs) === 91) {
      const rb = prevText.indexOf("]", pcs + 1);
      const esc = prevText.indexOf("\\]", pcs + 1);
      if (rb < 0 || rb >= pe || esc >= 0 && esc < pe) return false;
    }
    labelChars += pe - fns + 1;
    prev = lineBefore(prevText, ps, bodyFrom);
  }
  return true;
}

// src/attr-values.ts
var BARE = /^[A-Za-z0-9\-_.:#/]+$/;
function refused(value) {
  if (BARE.test(readValue(value))) return void 0;
  if (value === "") return "a quoted value is not empty";
  if (/[\x00-\x1f\x7f-\x9f]/.test(value)) return "a quoted value is on one line, with no tab or control character";
  if (value.includes("\\")) return "a quoted value has no escapes and no backslash";
  if (value.includes('"')) return 'a quoted value holds no "';
  return hasReference(value) ? "a quoted value holds no character reference, escape or line break" : void 0;
}
function literalBlock(w) {
  let i = 1;
  let found;
  const at = (pattern, from) => {
    pattern.lastIndex = from;
    return pattern.test(w) ? pattern.lastIndex : -1;
  };
  for (; ; ) {
    i = at(/\s*/y, i);
    if (w[i] === "}") return found && { ...found, close: i + 1 };
    let e = at(/[#.][^\s{}"'=]+/y, i);
    if (e < 0) {
      const v = at(/[^\s={}"'#.]+=/y, i);
      if (v < 0) return void 0;
      if (w[v] === "'") {
        e = at(/'[^'}\n]*'/y, v);
        found = { from: v, to: e, why: "single quotes do not quote a value" };
      } else if (w[v] === '"') {
        e = at(/"[^"\n]*"/y, v);
        if (e < 0 || at(/[\s}]/y, e) < 0) {
          const q = /"[^}\n]*"(?=\s*\})/y;
          e = at(q, v);
          const inner = w.slice(v + 1, e - 1);
          if (e < 0 || !inner.includes('"') || /"[^\s"=]*=/.test(inner)) return void 0;
          found = { from: v, to: e, why: 'a quoted value holds no "' };
        }
      } else e = at(/[^\s{}"'=<>`]+/y, v);
    }
    if (e < 0 || at(/[\s}]/y, e) < 0) return void 0;
    i = e;
  }
}
function decoded(text) {
  let out = "";
  const at = [];
  const each = /\\[!-/:-@[-`{-~]|&#?\w+;|[^]/g;
  for (let m = each.exec(text); m; m = each.exec(text)) {
    const read = m[0][0] === "\\" && m[0].length > 1 ? m[0][1] : readValue(m[0]);
    for (let i = 0; i < read.length; i++) at.push(m.index + (read === m[0] ? i : 0));
    out += read;
  }
  at.push(text.length);
  return { text: out, at };
}
function codeSpans(text) {
  const out = [];
  const runs = /\\.|`+/gs;
  for (let m = runs.exec(text); m; m = runs.exec(text)) {
    if (m[0][0] !== "`") continue;
    const close = new RegExp("(?<!`)`{" + m[0].length + "}(?!`)", "g");
    close.lastIndex = runs.lastIndex;
    const end = close.exec(text);
    if (!end) continue;
    out.push([m.index, end.index + m[0].length]);
    runs.lastIndex = end.index + m[0].length;
  }
  return out;
}
var isGloss2 = (t) => (t.attrGet("class") || "").split(/\s+/).includes("gloss");
function badValues(tokens, offset, srcLines) {
  const found = /* @__PURE__ */ new Map();
  const report = (line, why, col, end) => {
    const d = col === void 0 ? { line, why } : { line, why, column: col + 1, endColumn: end + 1 };
    found.set(`${line}:${col}:${why}`, d);
  };
  let table = false;
  const values = (text, open, line, gloss, place2) => {
    for (let b = blockAt(text, open); b; b = blockAt(text, b.close)) {
      for (const t of b.toks) {
        if (t.kind !== "kv") continue;
        const quoted = t.vStart !== void 0 && text[t.vStart - 1] === '"';
        let why = quoted ? refused(table ? t.value.replace(/\\\|/g, "|") : t.value) : void 0;
        if (gloss && t.value.includes("`")) why = "a value on a gloss fence holds no backtick";
        if (!why) continue;
        const from = quoted && !t.value.includes("\n") ? place2(t.vStart - 1) : void 0;
        if (from) report(from.line, why, from.col, from.col + t.vEnd - t.vStart + 2);
        else report(line, why);
      }
    }
  };
  const lineValues = (n, from, gloss = false) => {
    const text = srcLines[n - 1];
    if (text !== void 0 && from >= 0) values(text, from, n, gloss, (at) => ({ line: n, col: at }));
  };
  const regions = /* @__PURE__ */ new Map();
  const linesOf = (first, end, copy) => {
    const key = `${first}:${end}:${copy}`;
    let l = regions.get(key);
    if (!l) {
      const region = new Region(srcLines, first, end);
      regions.set(key, l = { region, code: codeSpans(region.text), used: /* @__PURE__ */ new Set(), from: /* @__PURE__ */ new Map(), readFrom: /* @__PURE__ */ new Map() });
    }
    return l;
  };
  const inCode = (code, at) => {
    let low = 0;
    for (let high = code.length; low < high; ) {
      const mid = low + high >> 1;
      if (code[mid][1] <= at) low = mid + 1;
      else high = mid;
    }
    return low < code.length && code[low][0] <= at;
  };
  const next = (l, raw) => {
    const find = (text, part, from, placeOf) => {
      let i2 = text.indexOf(part, from.get(part));
      while (i2 >= 0 && (l.used.has(placeOf(i2)) || inCode(l.code, placeOf(i2)))) i2 = text.indexOf(part, i2 + 1);
      from.set(part, i2 < 0 ? text.length : i2 + 1);
      if (i2 >= 0) l.used.add(placeOf(i2));
      return i2;
    };
    for (const written of raw.includes("|") ? [raw, raw.replace(/\|/g, "\\|")] : [raw]) {
      const at = find(l.region.text, written, l.from, (i2) => i2);
      if (at >= 0) return { at, end: at + written.length };
    }
    const d = l.read ||= decoded(l.region.text);
    const i = find(d.text, raw, l.readFrom, (j) => d.at[j]);
    return i < 0 ? void 0 : { at: d.at[i], end: d.at[i + raw.length] };
  };
  const inText = (l, raw, line, gloss) => {
    const where = next(l, raw);
    const written = where ? l.region.text.slice(where.at, where.end) : raw;
    values(
      written,
      0,
      where ? l.region.at(where.at).line : line,
      gloss,
      (at) => where ? l.region.at(where.at + at) : void 0
    );
  };
  const literal = (children, l, line) => {
    let s = "";
    let link = 0;
    for (const c of children) {
      if (c.type === "link_close") link--;
      else if (link) continue;
      else if (c.type === "link_open") {
        link++;
        s += "";
      } else if (c.type === "text" || c.type === "text_special") s += c.content;
      else if (c.type === "softbreak" || c.type === "hardbreak") s += "\n";
      else if (c.type === "code_inline" || c.type === "image") s += "";
      else s += c.nesting === -1 ? "" : "";
    }
    if (!/['"]/.test(s)) return;
    const last = s.trimEnd().length;
    for (let i = s.indexOf("{"); i >= 0; i = s.indexOf("{", i + 1)) {
      const before = s.slice(Math.max(0, i - 1), i);
      const starts = i === 0 || before === "]" || before === "";
      if (!starts && !/[\s.,:;!?%)]/.test(before)) continue;
      const w = s.slice(i, i + 501);
      if (!/^\{[^{}]*?['"]/.test(w)) continue;
      const bad = literalBlock(w);
      if (!bad || !(starts || i + bad.close === last)) continue;
      const where = next(l, w.slice(0, bad.close));
      if (!where) report(line, bad.why);
      else if (l.region.text[where.at - 1] !== "\\") {
        const written = decoded(l.region.text.slice(where.at, where.end));
        const a = l.region.at(where.at + written.at[bad.from]);
        const b = l.region.at(where.at + written.at[bad.to - 1]);
        if (a.line === b.line) report(a.line, bad.why, a.col, b.col + 1);
        else report(a.line, bad.why);
      }
    }
  };
  let block = [offset, offset + 1];
  for (const t of tokens) {
    if (t.type === "table_open") table = true;
    else if (t.type === "table_close") table = false;
    if (t.map && t.type !== "inline") block = [offset + t.map[0], offset + t.map[1]];
    const line = (t.map ? offset + t.map[0] : block[0]) + 1;
    const meta = t.meta;
    const own = t.type === "fwmd_attr_line" && t.map && !meta?.lost ? [t.map] : [];
    for (const [from, to] of [...own, ...meta?.fwmdLines || []]) {
      for (let n = offset + from + 1; n <= offset + to; n++) lineValues(n, (srcLines[n - 1] || "").indexOf("{"));
    }
    const gloss = isGloss2(t);
    if (t.type === "div_open") lineValues(line, /:{3,}\s*(?=\{)/.exec(srcLines[line - 1] || "") ? srcLines[line - 1].indexOf("{") : -1);
    else if (t.type === "fence" && t.attrs) lineValues(line, (srcLines[line - 1] || "").indexOf("{"), gloss);
    for (const raw of t.type === "heading_open" ? meta?.fwmdRaw || [] : []) {
      const at = (srcLines[line - 1] || "").lastIndexOf(raw);
      values(raw, 0, line, false, (i) => at < 0 ? void 0 : { line, col: at + i });
    }
    if (t.type !== "inline" || !t.children) continue;
    const l = linesOf(line - 1, t.map ? offset + t.map[1] : block[1], t.meta?.copy);
    for (const c of t.children) {
      for (const raw of c.meta?.fwmdRaw || []) {
        if (/["`]/.test(raw)) inText(l, raw, line, isGloss2(c));
      }
    }
    literal(t.children, l, line);
  }
  return [...found.values()].sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
}

// src/check-rules.ts
var GUID2 = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
function sortByLine(diagnostics) {
  return diagnostics.sort((a, b) => a.line - b.line);
}
function checkFrontMatter(version, lines) {
  const out = [];
  if (version !== void 0 && version !== "1") {
    out.push({ code: "fwmd.version.unsupported", severity: "error", message: `fwmd: ${version} is not supported (expected 1)`, line: 1 });
  }
  for (const k of scanKeyboards(lines)) {
    if (!parseKeyboard(k.value)) {
      out.push({
        code: "fwmd.ws.bad-keyboard",
        severity: "warning",
        line: k.line,
        message: `keyboard of ${k.tag} is not keyman:<id> or system:<layout>: ${k.value}`
      });
    }
  }
  return out;
}
function checkTokens(tokens, ctx, srcLines, whole) {
  const out = [];
  const report = (severity, code, line, message, endLine, at) => {
    const d = { code, severity, message, line: at ? at.line : line };
    if (at) {
      d.column = at.col + 1;
      d.endColumn = at.end + 1;
    }
    if (endLine !== void 0 && endLine > d.line) d.endLine = endLine;
    out.push(d);
  };
  const glossAt = (line, where) => {
    const text = srcLines[line - 1];
    if (!where || text === void 0) return void 0;
    if ("fence" in where) {
      const m = /[`~]{3,}.*?\s*$/.exec(text);
      return m ? { line, col: m.index, end: m.index + m[0].trimEnd().length } : void 0;
    }
    const base = text.endsWith(where.raw) ? text.length - where.raw.length : -1;
    return base < 0 ? void 0 : { line, col: base + where.start, end: base + where.end };
  };
  const lineOf = (t) => ctx.offset + (t.map ? t.map[0] : 0) + 1;
  const endOf = (t) => ctx.offset + (t.map ? t.map[1] : 1);
  const same2 = (tag, id) => {
    const { reason } = matchWritingSystem(tag, id === void 0 ? [] : [id]);
    return reason !== void 0 && reason !== "region-ignored";
  };
  const wsIds = Object.keys(ctx.ws);
  const hostWsIds = ctx.hostWs ? Object.keys(ctx.hostWs) : [];
  const declared = (tag, line, at) => {
    const m = matchWritingSystem(tag, wsIds);
    if (m.reason === "region-ignored") {
      const hm = hostWsIds.length ? matchWritingSystem(tag, hostWsIds) : void 0;
      if (!hm || hm.reason === "region-ignored" || hm.id === void 0) {
        report(
          "info",
          "fwmd.ws.region-ignored",
          line,
          `writing system ${tag} uses the font, direction and keyboard of ${m.id}`,
          void 0,
          at
        );
      }
    } else if (m.id === void 0 && wsIds.length > 0 && !same2(tag, ctx.vernacular) && !same2(tag, ctx.analysis)) {
      const hm = hostWsIds.length ? matchWritingSystem(tag, hostWsIds) : void 0;
      if (hm?.reason === "region-ignored") {
        report(
          "info",
          "fwmd.ws.region-ignored",
          line,
          `writing system ${tag} uses the font, direction and keyboard of ${hm.id}`,
          void 0,
          at
        );
      } else if (!hm || hm.id === void 0) {
        const misses = [.../* @__PURE__ */ new Set([...m.nearMisses, ...hm?.nearMisses || []])].sort();
        const near = misses.length ? ` (not used for it: ${misses.join(", ")})` : "";
        report("warning", "fwmd.ws.undeclared", line, `writing system ${tag} is not in writing-systems${near}`, void 0, at);
      }
    }
  };
  const diag = {
    report: (s, c, l, m, w) => report(s, c, l, m, void 0, glossAt(l, w)),
    declared: (tag, line, w) => declared(tag, line, glossAt(line, w))
  };
  const idAt = (line, id) => {
    const text = srcLines[line - 1];
    if (text === void 0) return void 0;
    for (let i = text.indexOf("{"); i >= 0; i = text.indexOf("{", i + 1)) {
      const b = blockAt(text, i);
      const tok = b && b.toks.find((x) => x.kind === "id" && x.name === id);
      if (tok) return { line, col: tok.start, end: tok.end };
    }
    return void 0;
  };
  for (const b of badValues(tokens, ctx.offset, srcLines)) {
    report(
      "error",
      "fwmd.attr.bad-value",
      b.line,
      b.why,
      void 0,
      b.column === void 0 ? void 0 : { line: b.line, col: b.column - 1, end: b.endColumn - 1 }
    );
  }
  const seenIds = /* @__PURE__ */ new Set();
  const numbers = {};
  const registered = /* @__PURE__ */ new Set();
  const register = (id, label, line) => {
    if (!id || !whole) return;
    if (seenIds.has(id)) report("error", "fwmd.gloss.duplicate-id", line, `duplicate id ${id}`, void 0, idAt(line, id));
    seenIds.add(id);
    if (label) numbers[id] = label;
  };
  const parse = (t) => parseGloss(t.content.replace(/\n$/, ""), ctx, lineOf(t), diag);
  let n = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "div_open" && hasClass(t, "example")) {
      let j = i + 1;
      while (j < tokens.length && !(tokens[j].type === "div_close" && tokens[j].level === t.level)) j++;
      const members = tokens.slice(i + 1, j).filter((x) => isGloss(x) && x.level === t.level + 1);
      if (members.length === 0) {
        if (whole) report("error", "fwmd.example.empty", lineOf(t), "an .example group has no gloss block", endOf(t));
        continue;
      }
      const parsed = members.map((m) => ({ m, g: parse(m) }));
      const num = parsed.some((p) => p.g) ? String(++n) : void 0;
      register(t.attrGet("id"), num, lineOf(t));
      let k = 0;
      for (const { m, g } of parsed) {
        registered.add(m);
        register(m.attrGet("id"), g ? num + letter(++k) : void 0, lineOf(m));
      }
    } else if (isGloss(t) && !registered.has(t)) {
      const g = parse(t);
      register(t.attrGet("id"), g ? String(++n) : void 0, lineOf(t));
    }
  }
  const LINE = 2 ** 24;
  const mk = (loc) => ({
    at: (a, b) => {
      if (!loc.block && !loc.region) return void 0;
      const p = loc.region ? loc.region.at(a) : { line: Math.floor(a / LINE), col: a % LINE };
      return { line: p.line, col: p.col, end: p.col + (b - a) };
    },
    cls: (name) => loc.block?.toks.find((x) => x.kind === "class" && x.name === name),
    lang: (tag) => loc.block?.toks.find((x) => x.kind === "kv" && x.name === "lang" && x.value === tag)
  });
  const resolve2 = (t, line, loc) => {
    const f = mk(loc);
    const tok = (a) => a ? f.at(a.start, a.end) : void 0;
    const hasV = hasClass(t, "v");
    const hasA = hasClass(t, "a");
    let tag = t.attrGet("lang");
    let tagAt;
    if ((hasV || hasA) && tag !== null) {
      report(
        "error",
        "fwmd.lang.duplicate",
        line,
        ".v/.a and lang= on the same element",
        void 0,
        loc.block && f.at(loc.block.open, loc.block.close)
      );
      return;
    } else if (hasV && hasA) {
      report(
        "error",
        "fwmd.lang.duplicate",
        line,
        ".v and .a on the same element",
        void 0,
        loc.block && f.at(loc.block.open, loc.block.close)
      );
      return;
    } else if (hasV) {
      if (!ctx.vernacular) {
        report("error", "fwmd.lang.no-vernacular", line, ".v used but front matter has no vernacular:", void 0, tok(f.cls("v")));
        return;
      }
      tag = ctx.vernacular;
      tagAt = tok(f.cls("v"));
    } else if (hasA) {
      if (!ctx.analysis) {
        report("error", "fwmd.lang.no-analysis", line, ".a used but front matter has no analysis:", void 0, tok(f.cls("a")));
        return;
      }
      tag = ctx.analysis;
      tagAt = tok(f.cls("a"));
    } else if (tag !== null) {
      const k = f.lang(tag);
      tagAt = k && k.vStart !== void 0 ? f.at(k.vStart, k.vEnd) : void 0;
    }
    if (tag === null) return;
    if (!validTag(tag)) report("error", "fwmd.lang.invalid-tag", line, `not a BCP 47 tag: ${tag}`, void 0, tagAt);
    else declared(tag, line, tagAt);
  };
  const divLoc = (t) => {
    const line = lineOf(t);
    const text = srcLines[line - 1];
    if (text === void 0) return {};
    const region = new Region(srcLines, line - 1, line);
    const m = /:{3,}\s*(?=\{)/.exec(text);
    if (m) return { region, block: blockAt(text, m.index + m[0].length) };
    const w = /:{3,}\s*([^\s{}]+)\s*$/.exec(text);
    if (!w) return { region };
    const start = w.index + w[0].indexOf(w[1], 3);
    return { region, block: { open: start, close: start + w[1].length, toks: [{ kind: "class", start, end: start + w[1].length, name: w[1] }] } };
  };
  const marked = (t, line, own) => {
    const ranges = t.meta?.fwmdLines;
    if (!ranges) return own;
    const found = [];
    const add = (n2, b) => {
      const move = (i) => n2 * LINE + i;
      const toks = b.toks.map((k) => ({
        ...k,
        start: move(k.start),
        end: move(k.end),
        ...k.vStart === void 0 ? {} : { vStart: move(k.vStart), vEnd: move(k.vEnd) }
      }));
      found.push({ open: move(b.open), close: move(b.close), toks });
    };
    if (own.block && own.region) add(line, { ...own.block });
    for (let r = ranges.length - 1; r >= 0; r--) {
      for (let n2 = ctx.offset + ranges[r][1]; n2 > ctx.offset + ranges[r][0]; n2--) {
        const text = srcLines[n2 - 1];
        for (let b = text === void 0 ? void 0 : blockAt(text, text.indexOf("{")); b; b = blockAt(text, b.close)) add(n2, b);
      }
    }
    if (!found.length) return {};
    const main = found.find((b) => b.toks.some((k) => k.kind === "class" && (k.name === "v" || k.name === "a"))) || found[0];
    return { block: { open: main.open, close: main.close, toks: found.flatMap((b) => b.toks) } };
  };
  const fenceLoc = (t) => {
    const text = srcLines[lineOf(t) - 1];
    const open = text === void 0 ? -1 : text.indexOf("{");
    return open < 0 ? {} : { region: new Region(srcLines, lineOf(t) - 1, lineOf(t)), block: blockAt(text, open) };
  };
  const attrBlockOf = (c, region, where) => {
    const segs = c.meta?.fwmdRawSegs;
    if (!segs?.length) return void 0;
    const blocks = [];
    for (const seg of segs) {
      const s = seg[0];
      if (s === void 0 || s < 0 || s >= where.length || where[s] < 0) continue;
      const b = blockAt(region.text, where[s]);
      if (b) blocks.push(b);
    }
    if (!blocks.length) return void 0;
    return blocks.length === 1 ? blocks[0] : { open: blocks[0].open, close: blocks[0].close, toks: blocks.flatMap((b) => b.toks) };
  };
  const destOf = (c, region, where) => {
    const d = c.dest;
    if (!d) return void 0;
    const [a, b] = d;
    if (a < 0 || a >= where.length || where[a] < 0) return void 0;
    const start = where[a];
    if (b <= a) return { start, end: start, text: "" };
    if (b - 1 >= where.length || where[b - 1] < 0) return void 0;
    const end = where[b - 1] + 1;
    return { start, end, text: region.text.slice(start, end) };
  };
  const regionCache = /* @__PURE__ */ new Map();
  const regionOf = (first, end) => {
    const key = first + ":" + end;
    let entry = regionCache.get(key);
    if (!entry) {
      const region = new Region(srcLines, first, end);
      const lines = [];
      let pos = 0;
      for (let i = first; i < end && i < srcLines.length; i++) {
        lines.push({ text: srcLines[i], start: pos });
        pos += srcLines[i].length + 1;
      }
      entry = { region, lines };
      regionCache.set(key, entry);
    }
    return entry;
  };
  let blockMap = [ctx.offset, ctx.offset + 1];
  let blockStart = 1;
  let atx = false;
  let outside = [blockStart, blockMap];
  let cachedRowKey = "";
  let cachedCells = [];
  for (const t of tokens) {
    if (t.type === "fwmd_note_use_open") {
      outside = [blockStart, blockMap];
    } else if (t.type === "fwmd_note_use_close") {
      [blockStart, blockMap] = outside;
    }
    if (t.type === "heading_open") atx = t.markup[0] === "#";
    else if (t.type === "heading_close") atx = false;
    if (t.map && t.type !== "inline") {
      blockStart = lineOf(t);
      blockMap = [ctx.offset + t.map[0], ctx.offset + t.map[1]];
    }
    if (resolvable(t)) resolve2(t, lineOf(t), marked(t, lineOf(t), t.type === "div_open" ? divLoc(t) : {}));
    else if (isGloss(t)) resolve2(t, lineOf(t), marked(t, lineOf(t), fenceLoc(t)));
    if (t.type !== "inline" || !t.children) continue;
    const ch = t.children;
    let line = t.map ? lineOf(t) : blockStart;
    const [first, end] = t.map ? [ctx.offset + t.map[0], ctx.offset + t.map[1]] : blockMap;
    const { region, lines } = regionOf(first, end);
    const meta = t.meta;
    let where;
    if (meta && meta.row !== void 0 && meta.from !== void 0 && meta.cell !== void 0) {
      const rowIdx = ctx.offset + meta.row - first;
      const rowLine = lines[rowIdx];
      const rowKey = `${first}:${end}:${rowIdx}:${meta.from}`;
      if (rowKey !== cachedRowKey) {
        cachedRowKey = rowKey;
        cachedCells = rowLine ? cellsOf(rowLine.text, meta.from) : [];
      }
      const cell = cachedCells[meta.cell];
      where = new Int32Array(t.content.length).fill(-1);
      if (rowLine && cell) {
        for (let i = 0; i < t.content.length; i++) {
          if (same(t.content[i], rowLine.text[cell.at[i]])) where[i] = rowLine.start + cell.at[i];
        }
      }
    } else {
      where = placeLines(t.content, lines, 0, atx);
    }
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (c.type === "softbreak" || c.type === "hardbreak") line++;
      else if (c.type === "span_open") {
        const block = attrBlockOf(c, region, where);
        const loc = block ? { block, region } : {};
        resolve2(c, line, loc);
      } else if (c.type === "image") {
        const block = attrBlockOf(c, region, where);
        const f = mk({ region });
        const guid = c.attrGet("guid");
        if (guid !== null && !GUID2.test(guid)) {
          const k = block?.toks.find((x) => x.kind === "kv" && x.name === "guid" && x.value === guid);
          report(
            "error",
            "fwmd.link.bad-guid",
            line,
            `guid= is not a GUID: ${guid}`,
            void 0,
            k && k.vStart !== void 0 ? f.at(k.vStart, k.vEnd) : void 0
          );
        }
      } else if (c.type === "link_open") {
        const block = attrBlockOf(c, region, where);
        const f = mk({ region });
        resolve2(c, line, block ? { block, region } : {});
        const d = destOf(c, region, where);
        const dest = d ? d.text : "";
        const guid = c.attrGet("guid");
        if (guid !== null && !GUID2.test(guid)) {
          const k = block?.toks.find((x) => x.kind === "kv" && x.name === "guid" && x.value === guid);
          report(
            "error",
            "fwmd.link.bad-guid",
            line,
            `guid= is not a GUID: ${guid}`,
            void 0,
            k && k.vStart !== void 0 ? f.at(k.vStart, k.vEnd) : void 0
          );
        }
        const href = c.attrGet("href") || "";
        const oid = /^\/objects\/(.*)$/.exec(href);
        if (oid && !GUID2.test(oid[1])) {
          const j = dest.indexOf("/objects/");
          report(
            "error",
            "fwmd.link.bad-guid",
            line,
            `/objects/ path is not a GUID: ${oid[1]}`,
            void 0,
            d && j >= 0 ? f.at(d.start + j + 9, d.end) : void 0
          );
        }
        if (whole && href.length > 1 && href.startsWith("#") && numbers[href.slice(1)] === void 0) {
          let text = "";
          for (let j = i + 1; j < ch.length && ch[j].type !== "link_close"; j++) text += ch[j].content;
          if (/^\(\d+[a-z]*\)$/.test(text)) {
            report(
              "error",
              "fwmd.ref.unknown",
              line,
              `no gloss example has id ${href.slice(1)}`,
              void 0,
              d && dest.startsWith("#") ? f.at(d.start, d.end) : void 0
            );
          }
        }
      }
    }
  }
  return out;
}

// src/runs.ts
function sourceRange(run, from, to) {
  const halves = (at) => (run.text.codePointAt(at - 1) ?? 0) > 65535;
  let start = -1;
  let end = -1;
  let covered = from;
  let replaceable = !halves(from) && !halves(to);
  for (const [index, source, length, size] of run.map) {
    if (index + length <= from || index >= to) continue;
    if (source < 0) return null;
    const literal = length === size;
    const at = literal ? source + Math.max(0, from - index) : source;
    if (start < 0) start = at;
    else if (at !== end) replaceable = false;
    if (!literal && (from > index || to < index + length)) replaceable = false;
    end = literal ? source + Math.min(length, to - index) : source + size;
    covered = Math.min(to, index + length);
  }
  return from >= 0 && from < to && covered === to && start >= 0 ? { from: start, to: end, replaceable } : null;
}
function readContext(head, options = {}) {
  const on = options.fwmd ?? true;
  const { meta, body } = splitFrontMatter(head);
  const read = readMeta(meta);
  const context = {
    fwmd: on === "marker" ? read.version === "1" : on,
    bodyStart: head.length - body.length
  };
  if (read.version !== void 0) context.version = read.version;
  if (read.vernacular !== void 0) context.vernacular = read.vernacular;
  if (read.analysis !== void 0) context.analysis = read.analysis;
  const ws = meta?.["writing-systems"];
  if (ws && typeof ws === "object") context["writing-systems"] = ws;
  return context;
}
var inlineStep = () => {
};
function makeParser(fwmd) {
  const md = new MarkdownIt2({ html: true });
  if (fwmd) {
    fwmdSyntax(md);
    md.core.ruler.disable("fwmd_front_matter");
  }
  noteSyntax(md);
  trackPositions(md);
  md.core.ruler.at("inline", inlineStep);
  md.core.ruler.disable("text_join");
  const rules = md.core.ruler.getRules("");
  const i = rules.indexOf(inlineStep);
  return { md, before: rules.slice(0, i), after: rules.slice(i + 1) };
}
var parsers = [];
var parserFor = (fwmd) => parsers[+fwmd] || (parsers[+fwmd] = makeParser(fwmd));
function normalizeLabel(label) {
  const { md } = parserFor(false);
  const key = md.utils.normalizeReference(label);
  return key.length > 1 && key.startsWith("^") ? noteKey(md, label) : key;
}
function isGlossFenceLine(line) {
  return parserFor(true).md.parse(line.trimStart(), {}).some(isGloss);
}
function splitLines(text, offset) {
  const out = [];
  const re = /\r\n?|\n/g;
  let start = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ text: text.slice(start, m.index), start: offset + start });
    start = re.lastIndex;
  }
  if (start < text.length) out.push({ text: text.slice(start), start: offset + start });
  return out;
}
var toCtx = (context) => ({
  vernacular: context.vernacular,
  analysis: context.analysis,
  version: context.version,
  ws: wsEntries(context),
  offset: 0
});
function itemLine({ marker, indent, content }) {
  const ordered = marker === "." || marker === ")";
  const written = ordered ? "1".padStart(content - indent - 5, "0") + marker : marker;
  return " ".repeat(indent) + written + " ".repeat(content - indent - written.length) + "x";
}
function reopen(divs, inside, fence) {
  let out = divs.map((d) => ":".repeat(d.fence) + " x\n").join("");
  if (inside?.list) out += inside.list.map((item) => itemLine(item) + "\n\n").join("");
  else if (inside) out += `|${"x|".repeat(inside.table)}
|${"-|".repeat(inside.table)}
`;
  return fence ? out + fence.char.repeat(fence.length) + "\n" : out;
}
var ownLang = (t, inherited) => {
  const lang = t.hidden ? null : t.attrGet("lang");
  return lang === null ? inherited : lang || void 0;
};
function headLength(block, context, offset) {
  let skip = Math.max(0, context.bodyStart - offset);
  if (!skip && offset === 0 && block.charCodeAt(0) === 65279) skip = 1;
  return Math.min(skip, block.length);
}
function parseBlocks(block, at, fence) {
  const { md } = parserFor(at.context.fwmd);
  let body = block.slice(headLength(block, at.context, at.offset));
  if (body && !/[\r\n]$/.test(body)) body += "\n";
  const open = at.context.fwmd ? at.divs || [] : [];
  const prefix = reopen(open, at.inside, fence);
  const src = (prefix + body).replace(/\r\n?/g, "\n").replace(/\0/g, "�");
  const env = {};
  const tokens = [];
  md.block.parse(src, md, env, tokens);
  return { tokens, src, open, env, prefix };
}
function readDefinitions(block, at) {
  const { env } = parseBlocks(block, at, at.fence);
  return Object.keys(env.references || {}).concat(Object.keys(env.fwmdNotes || {}));
}
function advanceDivs(block, at) {
  const { context } = at;
  const { tokens, src, open } = parseBlocks(block, at, at.fence);
  const lines = src.split("\n").length - (src.endsWith("\n") ? 1 : 0);
  markLostLines(tokens);
  applyAttrLines(tokens);
  const ctx = toCtx(context);
  const stack = [];
  let code;
  let nested = 0;
  let seen = 0;
  for (const t of tokens) {
    if (t.type === "blockquote_open" || t.type === "list_item_open" || t.type === "fwmd_note_open") nested++;
    else if (t.type === "blockquote_close" || t.type === "list_item_close" || t.type === "fwmd_note_close") nested--;
    else if (t.type === "div_open") {
      const meta = t.meta;
      let lang;
      if (seen < open.length) lang = open[seen].lang;
      else {
        resolveToken(ctx, t);
        lang = ownLang(t, stack[stack.length - 1]?.lang);
      }
      seen++;
      if (!nested && !meta.closed && t.map[1] === lines) stack.push(lang === void 0 ? { fence: meta.fence } : { fence: meta.fence, lang });
    } else if (t.type === "fence" && !nested && t.map && t.map[1] === lines) {
      if (t.content.split("\n").length - 1 >= t.map[1] - t.map[0] - 1) {
        code = { char: t.markup[0], length: t.markup.length };
      }
    }
  }
  return code ? { divs: stack, fence: code } : { divs: stack };
}
var DELIMITER_ROW = /^[ \t]*(?!- )[|:-][|:\- \t]+$/;
function findCuts(block, at) {
  const { context, inside } = at;
  const { tokens, src, open, prefix } = parseBlocks(block, at);
  if (context.fwmd) {
    markLostLines(tokens);
    applyAttrLines(tokens);
  }
  const ctx = toCtx(context);
  const skip = headLength(block, context, at.offset);
  const headLines = splitLines(block.slice(0, skip).replace(/^\uFEFF/, ""), 0).length;
  const lines = splitLines(block.slice(skip), at.offset + skip);
  const text = src.split("\n");
  const first = prefix.split("\n").length - 1;
  const found = [];
  const divs = [];
  const items = [];
  let others = 0;
  let seen = 0;
  let itemLineSeen = -1;
  let pending = false;
  let previous = "";
  let started = -1;
  let list;
  let held = !inside;
  let table;
  const cut = (into, n, within) => {
    if (n <= first || n - first >= lines.length - 1) return;
    const line = (at.line ?? 1) + headLines + n - first;
    into.push({ offset: lines[n - first].start, line, divs: divs.slice(), ...within && { inside: within } });
  };
  for (const t of tokens) {
    if (t.type === "inline") continue;
    const before = previous;
    previous = t.type;
    if (t.nesting === -1) {
      if (t.type === "div_close") divs.pop();
      else if (t.type === "table_close") table = void 0;
      else if (t.type === "list_item_close") {
        others--;
        if (others < items.length) items.pop();
      } else if (t.type === "blockquote_close" || t.type === "fwmd_note_close") others--;
      else if (list && t.level === list.level && /_list_close$/.test(t.type)) {
        if (!list.marked) for (const c of list.cuts) found.push(c);
        else if (list.carried) return null;
        list = void 0;
      }
      continue;
    }
    const n = t.map ? t.map[0] : -1;
    if (!others && !list && !pending && n > first && n > started && /^[ \t]*$/.test(text[n - 1]) && !(/_list_open$/.test(t.type) && /_list_close$/.test(before))) cut(found, n);
    started = Math.max(started, n);
    if (t.type === "fwmd_attr_line") {
      pending = true;
      if (list) list.marked = true;
      continue;
    }
    if (t.type !== "fwmd_refdef" && t.type !== "fwmd_note_open") pending = false;
    if (t.type === "div_open") {
      const meta = t.meta;
      let lang;
      if (seen < open.length) lang = open[seen].lang;
      else {
        resolveToken(ctx, t);
        lang = ownLang(t, divs[divs.length - 1]?.lang);
      }
      seen++;
      divs.push(lang === void 0 ? { fence: meta.fence } : { fence: meta.fence, lang });
    } else if (t.type === "blockquote_open" || t.type === "fwmd_note_open") others++;
    else if (/_list_open$/.test(t.type) && !list && !others) {
      const carried = !!inside?.list && n >= open.length && !held;
      if (context.fwmd && resolvable(t)) resolveToken(ctx, t);
      const lang = carried ? inside.lang : ownLang(t, divs[divs.length - 1]?.lang);
      list = { level: t.level, line: n, divs: divs.length, lang, carried, marked: false, cuts: [] };
    } else if (t.type === "list_item_open") {
      if (list && others === items.length) {
        if (n === first && items.length === inside?.list?.length) held = true;
        if (n !== itemLineSeen && (items.length || n !== list.line) && divs.length === list.divs && !DELIMITER_ROW.test(text[n + 1] ?? "")) {
          const within = { list: items.slice() };
          if (list.lang !== void 0) within.lang = list.lang;
          cut(list.cuts, n, within);
        }
        items.push({ marker: t.markup, ...t.meta });
      }
      itemLineSeen = n;
      others++;
    } else if (t.type === "table_open") {
      if (!others && !list) {
        const carried = inside?.table !== void 0 && n >= open.length && n < first;
        table = { columns: 0, lang: carried ? inside.lang : ownLang(t, divs[divs.length - 1]?.lang) };
      }
    } else if (t.type === "th_open") {
      if (table) table.columns++;
    } else if (t.type === "tr_open" && table && (before === "tbody_open" || before === "tr_close")) {
      if (n === first && inside?.table === table.columns) held = true;
      const within = { table: table.columns };
      if (table.lang !== void 0) within.lang = table.lang;
      cut(found, n, within);
    }
  }
  return held ? found : null;
}
function updateCuts(prevText, prevCuts, nextText, at) {
  if (prevCuts !== null && prevCuts.length === 0) {
    if (prevText === nextText) return [];
    if (canSkipFindCuts(prevText, nextText, { offset: at.offset, bodyStart: at.context.bodyStart })) return [];
  }
  return findCuts(nextText, at);
}
var Builder = class {
  runs = [];
  run;
  broken = true;
  /** The next text starts a new group. */
  break() {
    this.broken = true;
  }
  add(text, from, length, lang, kind, fallback) {
    let run = this.run;
    const group = this.broken || !run ? from < 0 ? fallback : from : run.group;
    if (!run || this.broken || run.lang !== lang || run.kind !== kind) {
      run = this.run = { text: "", from: -1, to: -1, map: [], kind, group };
      if (lang !== void 0) run.lang = lang;
      this.runs.push(run);
      this.broken = false;
    }
    const at = run.text.length;
    run.text += text;
    const last = run.map[run.map.length - 1];
    const literal = text.length === length;
    if (from < 0) length = 0;
    if (last && literal && from >= 0 && last[1] >= 0 && last[2] === last[3] && last[1] + last[3] === from) {
      last[2] += text.length;
      last[3] += length;
    } else run.map.push([at, from, text.length, length]);
    if (from >= 0) {
      if (run.from < 0) run.from = from;
      run.to = from + length;
    }
  }
};
function emit(p, content, where, start, length, text, lang, kind, fallback) {
  const source = (at) => p.file[at - p.offset];
  if (length !== text.length) {
    const from = start >= 0 ? where[start] : -1;
    const whole = from >= 0 && where[start + length - 1] === from + length - 1;
    p.builder.add(text, whole ? from : -1, length, lang, kind, fallback);
    return;
  }
  for (let i = 0; i < length; ) {
    const at = start >= 0 ? where[start + i] : -1;
    if (at >= 0 && text[i] === "\n") {
      const wide = source(at) === "\r" && source(at + 1) === "\n" ? 2 : 1;
      p.builder.add("\n", at, wide, lang, kind, fallback);
      i++;
      continue;
    }
    const good = (j2) => {
      const w = start >= 0 ? where[start + j2] : -1;
      return w >= 0 && same(content[start + j2], source(w)) && (text[j2] === content[start + j2] || text[j2] === "{");
    };
    const placed = good(i);
    let j = i + 1;
    while (j < length && text[j] !== "\n" && good(j) === placed && (!placed || where[start + j] === at + (j - i))) j++;
    p.builder.add(text.slice(i, j), placed ? at : -1, j - i, lang, kind, fallback);
    i = j;
  }
}
function emitInline(p, token, where, ctx, lang, fallback) {
  const langs = [lang];
  let bare = 0;
  p.builder.break();
  for (const t of token.children || []) {
    if ((t.type === "link_open" || t.type === "link_close") && t.info === "auto") {
      bare += t.nesting;
      p.builder.break();
      continue;
    }
    if (bare || t.type === "code_inline" || t.type === "html_inline" || t.type === "image" || t.type === "fwmd_note_ref") {
      p.builder.break();
      continue;
    }
    if ((t.type === "span_open" || t.type === "link_open") && ctx) resolveToken(ctx, t);
    if (t.nesting === 1) langs.push(ownLang(t, langs[langs.length - 1]));
    else if (t.nesting === -1) {
      if (langs.length > 1) langs.pop();
    } else if (t.type === "text" || t.type === "text_special" || t.type === "softbreak" || t.type === "hardbreak") {
      const br = t.type === "softbreak" || t.type === "hardbreak";
      const content = br ? "\n" : t.content;
      if (!content) continue;
      const own = langs[langs.length - 1];
      const seg = t.lost ? void 0 : t.seg;
      let done = 0;
      for (let i = 0; seg && i < seg.length && done < content.length; i += 3) {
        const start = seg[i];
        let size = seg[i + 1];
        let length = seg[i + 2];
        if (length > content.length - done) {
          if (size === length) size = content.length - done;
          length = content.length - done;
        }
        emit(p, token.content, where, start, size, content.slice(done, done + length), own, "prose", fallback);
        done += length;
      }
      if (done < content.length) p.builder.add(content.slice(done), -1, 0, own, "prose", fallback);
    }
  }
}
function emitGloss(p, token, lines, ctx, lang) {
  const content = token.content.replace(/\n$/, "");
  const where = new Int32Array(content.length).fill(-1);
  const starts = [];
  let from = 0;
  content.split("\n").forEach((part, i) => {
    starts.push(from);
    alignLine(where, from, part, lines[token.map[0] + 1 + i]);
    from += part.length + 1;
  });
  for (const tier of readGlossTiers(content, ctx).tiers) {
    if (NO_LANG.has(tier.marker) || !tier.text) continue;
    const at = tier.line - 1;
    const start = starts[at] + tier.textStart;
    const line = lines[token.map[0] + 1 + at];
    p.builder.break();
    emit(p, content, where, start, tier.text.length, tier.text, tierTag(ctx, tier) ?? lang, tier.marker, line.start);
  }
}
function* readBlockSteps(block, at) {
  const { context } = at;
  const skip = headLength(block, context, at.offset);
  const body = block.slice(skip);
  const head = block.slice(0, skip).replace(/^\uFEFF/, "");
  const headLines = head ? splitLines(head, 0).map((l) => l.text) : [];
  const parser = parserFor(context.fwmd);
  const { md } = parser;
  const divs = context.fwmd ? at.divs || [] : [];
  const prefix = reopen(divs, at.inside);
  const added = prefix.split("\n").length - 1;
  const lines = Array.from({ length: added }, () => ({ text: "", start: -1 })).concat(splitLines(body, at.offset + skip));
  const references = {};
  const notes = {};
  for (const label of at.definitions || []) {
    const key = normalizeLabel(label);
    if (key.length > 1 && key.startsWith("^")) notes[key] = true;
    else references[key] = { href: "", title: "" };
  }
  const env = { references, fwmdNotes: notes, referenceBudget: Math.max(1e5, prefix.length + body.length) };
  const state = new md.core.State(prefix + body, md, env);
  for (const rule of parser.before) rule(state);
  const tokens = state.tokens;
  yield;
  for (const t of tokens) {
    if (t.type !== "inline") continue;
    md.inline.parse(t.content, md, env, t.children);
    checkSegments(t.children);
    yield;
  }
  for (const rule of parser.after) {
    rule(state);
    yield;
  }
  if (context.fwmd) applyAttrLines(tokens);
  const ctx = toCtx(context);
  let diagnostics = [];
  if (context.fwmd) {
    const source = lines.map((l, i) => i < divs.length ? "::: x" : l.text);
    const found = checkTokens(tokens, ctx, source, false);
    const move = (line) => line - added + headLines.length;
    for (const d of found) {
      d.line = move(d.line);
      if (d.endLine !== void 0) d.endLine = move(d.endLine);
    }
    const front = headLines.length ? checkFrontMatter(context.version, headLines) : [];
    diagnostics = sortByLine(front.concat(found));
    for (const d of diagnostics) {
      d.line += (at.line ?? 1) - 1;
      if (d.endLine !== void 0) d.endLine += (at.line ?? 1) - 1;
    }
    yield;
  }
  const p = { builder: new Builder(), file: block, offset: at.offset };
  const langs = [void 0];
  let blockLine = 0;
  let atx = false;
  let row = -1;
  let cells = [];
  let seen = 0;
  let carried = at.inside;
  for (const t of tokens) {
    if (t.type === "div_open") {
      if (seen < divs.length) {
        langs.push(divs[seen++].lang);
        continue;
      }
    }
    if (context.fwmd && (resolvable(t) || isGloss(t))) resolveToken(ctx, t);
    if (t.map && t.type !== "inline") blockLine = t.map[0];
    if (t.type === "heading_open") atx = t.markup[0] === "#";
    else if (t.type === "heading_close") atx = false;
    if (carried && t.map && t.map[0] >= divs.length && (carried.list ? /_list_open$/.test(t.type) : t.type === "table_open")) {
      langs.push(carried.lang);
      carried = void 0;
    } else if (t.nesting === 1) langs.push(t.type === "fwmd_note_open" ? void 0 : ownLang(t, langs[langs.length - 1]));
    else if (t.nesting === -1) {
      if (langs.length > 1) langs.pop();
    } else if (isGloss(t) && t.map) {
      emitGloss(p, t, lines, ctx, ownLang(t, langs[langs.length - 1]));
      yield;
    } else if (t.type === "inline") {
      const meta = t.meta;
      if ((meta ? meta.row : t.map ? t.map[0] : blockLine) < added) continue;
      let where;
      let line;
      if (meta) {
        line = lines[meta.row];
        if (row !== meta.row) {
          row = meta.row;
          cells = cellsOf(line.text, meta.from);
        }
        const cell = cells[meta.cell];
        where = new Int32Array(t.content.length).fill(-1);
        for (let i = 0; cell && i < t.content.length; i++) {
          if (same(t.content[i], line.text[cell.at[i]])) where[i] = line.start + cell.at[i];
        }
      } else {
        const first = t.map ? t.map[0] : blockLine;
        line = lines[first];
        where = placeLines(t.content, lines, first, atx);
      }
      emitInline(p, t, where, context.fwmd ? ctx : void 0, langs[langs.length - 1], line.start);
      yield;
    }
  }
  return { runs: p.builder.runs, diagnostics };
}
function readBlock(block, at) {
  const steps = readBlockSteps(block, at);
  for (; ; ) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
export {
  advanceDivs,
  canCutBefore,
  canSkipFindCuts,
  findCuts,
  fwmdSyntax,
  isGlossFenceLine,
  matchWritingSystem,
  normalizeLabel,
  readBlock,
  readBlockSteps,
  readContext,
  readDefinitions,
  sourceRange,
  updateCuts
};
