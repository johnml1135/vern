import { describe, expect, it } from "vitest";
import {
  AnnotatedTextBuilder,
  androidStringsExtractor,
  createXmlExtractor,
  jsonExtractor,
  resxExtractor,
  tmxExtractor,
  xliffExtractor,
  xmlExtractor,
} from "../src/index.ts";

const view = (xs: { text: string; languages?: string[] }[]) =>
  xs.map((s) => [s.text, s.languages?.[0]]);

describe("xml", () => {
  it("decodes entities and CRLF with ranges covering the whole reference", () => {
    const raw = "<r>R&amp;D &#x1F600; a\r\nb</r>";
    const [s] = xmlExtractor.extract(raw).spans;
    expect(s?.text).toBe("R&D \u{1F600} a\nb");
    expect(s?.map.rangeToRaw([1, 2])).toEqual([raw.indexOf("&amp;"), raw.indexOf("&amp;") + 5]);
    const at = s?.text.indexOf("\n") ?? 0;
    expect(s?.map.rangeToRaw([at, at + 1])).toEqual([raw.indexOf("\r"), raw.indexOf("\r") + 2]);
    expect(raw[s?.map.toRaw(at + 1) ?? 0]).toBe("b");
  });

  it("joins text across comments and CDATA, skips the markup", () => {
    const raw = "<r>one <!-- c -->two <![CDATA[<x> & y]]>three</r>";
    const [s] = xmlExtractor.extract(raw).spans;
    expect(s?.text).toBe("one two <x> & ythree");
    expect(raw.slice(...(s?.map.rangeToRaw([8, 11]) ?? [0, 0]))).toBe("<x>");
    const y = s?.text.indexOf("y") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([y, y + 6]) ?? [0, 0]))).toBe("y]]>three");
    expect(raw[s?.map.toRaw(s.text.indexOf("three")) ?? 0]).toBe("t");
  });

  it("keeps an xml:lang stack, with an empty value resetting it", () => {
    const raw =
      '<d xml:lang="en"><p>Hello</p><p xml:lang="fr">Bonjour</p><p xml:lang="">Unknown</p></d>';
    expect(view(xmlExtractor.extract(raw).spans)).toEqual([
      ["Hello", "en"],
      ["Bonjour", "fr"],
      ["Unknown", undefined],
    ]);
  });

  it("starts a new span at each element and when the language changes", () => {
    const raw = '<p xml:lang="en">a <i>b</i> c <i xml:lang="ar">كتاب</i> d</p>';
    expect(view(xmlExtractor.extract(raw).spans)).toEqual([
      ["a", "en"],
      ["b", "en"],
      ["c", "en"],
      ["كتاب", "ar"],
      ["d", "en"],
    ]);
  });

  it("config rules map element paths to languages, join inline elements and skip others", () => {
    const ex = createXmlExtractor({
      id: "cfg",
      kinds: ["cfg"],
      rules: [
        { path: "/doc/en", language: "en" },
        { path: "/doc/*/vern", language: "qaa" },
        { path: "code", action: "skip" },
        { path: "em", action: "inline" },
      ],
    });
    const raw =
      "<doc><en>Hi <em>there</em> <code>x = 1</code> you</en><a><vern>kitabu</vern></a></doc>";
    expect(view(ex.extract(raw).spans)).toEqual([
      ["Hi there", "en"],
      ["you", "en"],
      ["kitabu", "qaa"],
    ]);
  });

  it("only extracts matched elements when prose is 'matched'", () => {
    const ex = createXmlExtractor({
      id: "m",
      kinds: ["m"],
      prose: "matched",
      rules: [{ path: "msg", action: "text" }],
    });
    expect(view(ex.extract("<r><id>skip me</id><msg>keep</msg></r>").spans)).toEqual([
      ["keep", undefined],
    ]);
  });

  it("returns what was read before a syntax error", () => {
    expect(xmlExtractor.extract("<r><p>fine</p><p>part</q></r>").spans.map((s) => s.text)).toEqual([
      "fine",
      "part",
    ]);
  });

  it("keeps UTF-16 offsets after astral characters", () => {
    const raw = '<r a="😀"><p>😀 x</p><p>é</p></r>';
    const [a, b] = xmlExtractor.extract(raw).spans;
    expect(a?.raw).toEqual([raw.indexOf("😀 x"), raw.indexOf("😀 x") + 4]);
    expect(raw[b?.map.toRaw(0) ?? 0]).toBe("é");
  });
});

describe("xliff", () => {
  const v12 = `<?xml version="1.0"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="sw" datatype="plaintext">
    <body>
      <trans-unit id="1">
        <source>Hello <g id="1">big</g> world &amp; <ph id="2">{0}</ph>more</source>
        <target>Habari <g id="1">kubwa</g> dunia</target>
        <note>translator note</note>
      </trans-unit>
      <trans-unit id="2"><source xml:lang="en-GB">Colour</source></trans-unit>
    </body>
  </file>
</xliff>`;
  it("reads XLIFF 1.2 languages from the file and skips placeholders and notes", () => {
    const spans = xliffExtractor.extract(v12).spans;
    expect(view(spans)).toEqual([
      ["Hello big world & more", "en"],
      ["Habari kubwa dunia", "sw"],
      ["Colour", "en-GB"],
    ]);
    expect(v12.slice(...(spans[0]?.map.rangeToRaw([10, 17]) ?? [0, 0]))).toBe("world &amp;");
  });

  it("reads XLIFF 2 srcLang and trgLang", () => {
    const raw =
      '<xliff version="2.0" srcLang="en" trgLang="fr"><file id="f"><unit id="u"><segment><source>Cat</source><target>Chat</target></segment></unit></file></xliff>';
    expect(view(xliffExtractor.extract(raw).spans)).toEqual([
      ["Cat", "en"],
      ["Chat", "fr"],
    ]);
  });
});

describe("tmx", () => {
  it("takes each segment's language from its tuv and skips inline codes", () => {
    const raw = `<tmx version="1.4"><header srclang="en"/><body>
<tu><tuv xml:lang="en"><seg>Save <bpt i="1">&lt;b&gt;</bpt>file<ept i="1">&lt;/b&gt;</ept></seg></tuv>
<tuv xml:lang="de"><seg>Datei &amp; mehr</seg></tuv></tu></body></tmx>`;
    expect(view(tmxExtractor.extract(raw).spans)).toEqual([
      ["Save file", "en"],
      ["Datei & mehr", "de"],
    ]);
  });
});

describe("android strings", () => {
  const raw = `<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
  <string name="app">Don\\'t \\"stop\\"\\nnow \\u00e9\\u{0}</string>
  <string name="n" translatable="false">Skip me</string>
  <string name="g">Hello <b>bold</b> <xliff:g id="x">%1$s</xliff:g> there</string>
  <string-array name="a"><item>One</item><item>Two &amp; three</item></string-array>
  <plurals name="p"><item quantity="one">1 day</item></plurals>
  <!-- a comment -->
</resources>`;
  it("unescapes backslash sequences and skips untranslatable strings", () => {
    const spans = androidStringsExtractor.extract(raw).spans;
    expect(spans.map((s) => s.text)).toEqual([
      'Don\'t "stop"\nnow éu{0}',
      "Hello bold",
      "there",
      "One",
      "Two & three",
      "1 day",
    ]);
    const s = spans[0];
    const q = s?.text.indexOf("'") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([q, q + 1]) ?? [0, 0]))).toBe("\\'");
    const e = s?.text.indexOf("é") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([e, e + 1]) ?? [0, 0]))).toBe("\\u00e9");
  });
});

describe("cdata with line ends", () => {
  it("maps CR and CRLF inside CDATA from the raw content start", () => {
    const raw = "<r>x<![CDATA[a\r\nb\rc]]>y</r>";
    const [s] = xmlExtractor.extract(raw).spans;
    expect(s?.text).toBe("xa\nb\ncy");
    const a = s?.text.indexOf("a") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([a, a + 1]) ?? [0, 0]))).toBe("a");
    expect(raw.slice(...(s?.map.rangeToRaw([a + 1, a + 2]) ?? [0, 0]))).toBe("\r\n");
    expect(raw.slice(...(s?.map.rangeToRaw([a + 3, a + 4]) ?? [0, 0]))).toBe("\r");
    expect(raw[s?.map.toRaw(a + 4) ?? 0]).toBe("c");
  });
});

describe("android translatable and markup", () => {
  it("applies translatable=false on arrays and plurals to their items", () => {
    const raw =
      '<resources><string-array name="a" translatable="false"><item>x1</item></string-array><plurals name="p" translatable="false"><item quantity="one">x2</item></plurals><string-array name="b"><item>kept</item></string-array></resources>';
    expect(androidStringsExtractor.extract(raw).spans.map((s) => s.text)).toEqual(["kept"]);
  });

  it("treats HTML tags (CDATA or escaped) and format specifiers as markup counted in offsets", () => {
    const raw =
      '<resources><string name="a"><![CDATA[<b>Hi</b> it\\\'s %1$s of 100%% %d ok]]></string><string name="b">&lt;i&gt;Yo&lt;/i&gt; 50% off %s</string></resources>';
    const [a, b] = androidStringsExtractor.extract(raw).spans;
    expect(a?.text).toBe("Hi it's  of 100  ok");
    expect(b?.text).toBe("Yo 50% off");
    const hi = a?.text.indexOf("Hi") ?? 0;
    expect(raw.slice(...(a?.map.rangeToRaw([hi, hi + 2]) ?? [0, 0]))).toBe("Hi");
    const q = a?.text.indexOf("'") ?? 0;
    expect(raw.slice(...(a?.map.rangeToRaw([q, q + 1]) ?? [0, 0]))).toBe("\\'");
    expect(raw.slice(...(b?.map.rangeToRaw([0, 2]) ?? [0, 0]))).toBe("Yo");
  });
});

describe("xliff protection and language nesting", () => {
  it("skips translate=no units and protected marks", () => {
    const raw =
      '<xliff version="1.2"><file source-language="en"><body><trans-unit translate="no"><source>Brand</source></trans-unit><trans-unit><source>Use <mrk mtype="protected">Foo</mrk> now <mrk mtype="term">bar</mrk></source></trans-unit></body></file></xliff>';
    expect(view(xliffExtractor.extract(raw).spans)).toEqual([
      ["Use", "en"],
      ["now bar", "en"],
    ]);
  });

  it("lets the nearest xml:lang beat the file-level language", () => {
    const raw =
      '<xliff version="1.2"><file source-language="en"><body><trans-unit xml:lang="fr"><source>Chat</source></trans-unit></body></file></xliff>';
    expect(view(xliffExtractor.extract(raw).spans)).toEqual([["Chat", "fr"]]);
  });
});

describe("android quoting", () => {
  it("keeps whitespace inside double quotes, collapses it outside, and escapes @ and ?", () => {
    const raw =
      '<resources><string name="a">"  keep   this  "</string><string name="b">  a \n  b\n c  </string><string name="c">\\@x \\?y say "hi  there" now</string></resources>';
    const spans = androidStringsExtractor.extract(raw).spans;
    expect(spans.map((s) => s.text)).toEqual([
      "  keep   this  ",
      "a b c",
      "@x ?y say hi  there now",
    ]);
    const s = spans[2];
    expect(raw.slice(...(s?.map.rangeToRaw([0, 1]) ?? [0, 0]))).toBe("\\@");
    const at = s?.text.indexOf("hi") ?? 0;
    expect(raw[s?.map.toRaw(at) ?? 0]).toBe("h");
    const q = spans[0];
    expect(raw.slice(...(q?.raw ?? [0, 0]))).toBe("  keep   this  ");
  });
});

describe("malformed xml", () => {
  // Policy (see createXmlExtractor): recoverable errors keep the text and continue; structural errors
  // stop reading but keep everything complete before them.
  it("keeps going past a bare ampersand, undefined entities and bad character references", () => {
    const raw =
      "<r><p>a & b</p><p>x &nbsp; y</p><p>n &#0; &#xD800; z</p><p>c &amp b</p><p>end</p></r>";
    expect(xmlExtractor.extract(raw).spans.map((s) => s.text)).toEqual([
      "a & b",
      "x &nbsp; y",
      "n &#0; &#xD800; z",
      "c &amp b",
      "end",
    ]);
    const [s] = xmlExtractor.extract(raw).spans;
    expect(raw.slice(...(s?.map.rangeToRaw([2, 3]) ?? [0, 0]))).toBe("&");
  });

  it("keeps DTD-declared entity references as raw text", () => {
    const raw = '<!DOCTYPE r [<!ENTITY e "hello">]><r><p>x &e; y</p><p>z</p></r>';
    expect(xmlExtractor.extract(raw).spans.map((s) => s.text)).toEqual(["x &e; y", "z"]);
  });

  it("stops at a structural error and keeps what came before", () => {
    expect(
      xmlExtractor.extract("<r><p>one</p><p>two</p></q><p>after</p></r>").spans.map((s) => s.text),
    ).toEqual(["one", "two"]);
    expect(xmlExtractor.extract("<r><p>one</p><p>two").spans.map((s) => s.text)).toEqual([
      "one",
      "two",
    ]);
    expect(xmlExtractor.extract("just words, no markup").spans).toEqual([]);
    expect(xmlExtractor.extract("").spans).toEqual([]);
  });
});

describe("resx", () => {
  it("reads string data values and skips resources with a type or mimetype", () => {
    const raw = `<root>
  <resheader name="resmimetype"><value>text/microsoft-resx</value></resheader>
  <data name="Hello" xml:space="preserve"><value>Hello &amp; welcome</value><comment>note</comment></data>
  <data name="Icon" type="System.Resources.ResXFileRef"><value>a.png;System.Drawing.Bitmap</value></data>
  <data name="Blob" mimetype="application/x-microsoft.net.object.binary.base64"><value>AAEC</value></data>
</root>`;
    expect(view(resxExtractor.extract(raw).spans)).toEqual([["Hello & welcome", undefined]]);
  });
});

describe("json", () => {
  it("extracts string values only and maps \\u escapes exactly", () => {
    const raw =
      '{ "key": "caf\\u00e9 \\ud83d\\ude00 \\"q\\" a\\\\b\\n", "n": 12, "arr": ["x", "", true, null, {"k": "v"}], /* c */ "t": "tab\\there" }';
    const spans = jsonExtractor.extract(raw).spans;
    expect(spans.map((s) => s.text)).toEqual(['café 😀 "q" a\\b\n', "x", "v", "tab\there"]);
    const s = spans[0];
    expect(s?.languages).toBeUndefined();
    const at = s?.text.indexOf("é") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([at, at + 1]) ?? [0, 0]))).toBe("\\u00e9");
    const e = s?.text.indexOf("😀") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([e, e + 2]) ?? [0, 0]))).toBe("\\ud83d\\ude00");
    expect(raw[s?.map.toRaw(at + 1) ?? 0]).toBe(" ");
    expect(raw.slice(...(s?.raw ?? [0, 0])).startsWith("caf")).toBe(true);
  });

  it("keeps a lone surrogate escape and tolerates comments and trailing commas", () => {
    const raw = String.raw`// lead
{"a": "x\ud800y", "b": ["z",],}`;
    expect(jsonExtractor.extract(raw).spans.map((s) => s.text)).toEqual(["x\ud800y", "z"]);
  });
});

describe("AnnotatedTextBuilder", () => {
  it("keeps markup in raw offsets and maps interpreted escapes whole", () => {
    const raw = "<b>caf&eacute; ok</b>";
    const b = new AnnotatedTextBuilder(0)
      .markup(3)
      .text("caf")
      .interpret("é", 8)
      .text(" ok")
      .markup(4);
    const s = b.build();
    expect(s.text).toBe("café ok");
    expect(s.raw).toEqual([3, 17]);
    expect(raw.slice(...s.map.rangeToRaw([3, 4]))).toBe("&eacute;");
    expect(raw[s.map.toRaw(4)]).toBe(" ");
  });
});

const codes = (xs: { severity: string; code: string }[]) => xs.map((d) => [d.severity, d.code]);

describe("xml diagnostics", () => {
  it("reports structural errors as errors pointing into the file, and clean files as none", () => {
    const raw = "<r><p>one</p><p>two</p></q><p>after</p></r>";
    const { diagnostics } = xmlExtractor.extract(raw);
    expect(codes(diagnostics)).toEqual([["error", "xml.malformed"]]);
    const [a, b] = diagnostics[0]?.raw ?? [-1, -1];
    expect(a).toBeGreaterThanOrEqual(raw.indexOf("</q>"));
    expect(b).toBeLessThanOrEqual(raw.indexOf("</q>") + 5);
    expect(diagnostics[0]?.message).toMatch(/\S/);
    expect(xmlExtractor.extract("<r><p>fine</p></r>").diagnostics).toEqual([]);
    expect(codes(xmlExtractor.extract("<r><p>one</p><p>two").diagnostics)).toEqual([
      ["error", "xml.malformed"],
    ]);
  });

  it("reports recoverable errors as warnings and keeps the text", () => {
    const raw = "<r><p>x &nbsp; y</p></r>";
    const r = xmlExtractor.extract(raw);
    expect(r.spans.map((s) => s.text)).toEqual(["x &nbsp; y"]);
    expect(codes(r.diagnostics)).toEqual([["warning", "xml.recoverable"]]);
    expect(raw.slice(...(r.diagnostics[0]?.raw ?? [0, 0]))).toContain("&nbsp;");
  });

  it("warns about a bare ampersand, but not inside CDATA or comments", () => {
    const raw = "<r><p>a & b</p><p><![CDATA[c & d]]><!-- e & f --></p></r>";
    const r = xmlExtractor.extract(raw);
    expect(r.diagnostics.map((d) => [d.code, raw.slice(...d.raw)])).toEqual([
      ["xml.recoverable", "&"],
    ]);
  });
});

describe("xml final text node", () => {
  it("keeps text at end of file with no closing tag", () => {
    const t = (raw: string) => xmlExtractor.extract(raw).spans.map((s) => s.text);
    expect(t("<r>abc")).toEqual(["abc"]);
    expect(t("<r>abc&amp;d")).toEqual(["abc&d"]);
    expect(t("<r><a>x</a> tail")).toEqual(["x", "tail"]);
    const raw = "<r>x &amp; y";
    const [s] = xmlExtractor.extract(raw).spans;
    expect(raw.slice(...(s?.map.rangeToRaw([2, 3]) ?? [0, 0]))).toBe("&amp;");
  });
});

describe("android quote state, entities and markup", () => {
  const one = (inner: string) =>
    androidStringsExtractor.extract(`<resources><string name="a">${inner}</string></resources>`);
  it("keeps the quote state across inline elements", () => {
    expect(one('"two  <b>spaced</b>  words"  out').spans.map((s) => s.text)).toEqual([
      "two  spaced  words out",
    ]);
  });
  it("treats &quot; like a quote character and \\&quot; as an escaped one", () => {
    expect(one("&quot;a   b&quot;  c").spans.map((s) => s.text)).toEqual(["a   b c"]);
    const raw = '<resources><string name="a">say \\&quot;hi\\&quot;</string></resources>';
    const [s] = androidStringsExtractor.extract(raw).spans;
    expect(s?.text).toBe('say "hi"');
    const at = s?.text.indexOf('"') ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([at, at + 1]) ?? [0, 0]))).toBe("\\&quot;");
  });
  it("keeps an escaped &lt;b&gt; as text but drops a real tag", () => {
    expect(one("a&lt;b&gt;c").spans.map((s) => s.text)).toEqual(["a<b>c"]);
    expect(one("x<b>y</b>").spans.map((s) => s.text)).toEqual(["xy"]);
  });
  it("keeps a word glued before the %, and reads a specifier whatever follows it", () => {
    const t = (x: string) => one(x).spans.map((s) => s.text);
    expect(t("20%off today")).toEqual(["20%off today"]);
    expect(t("5%d%%")).toEqual(["5%d"]);
    expect(t("%dm ago")).toEqual(["m ago"]);
    expect(t("%dKB free, %dMB %s%s used")).toEqual(["KB free, MB  used"]);
    expect(t("Open %sfile")).toEqual(["Open file"]);
    expect(t("%d KB and %1$s")).toEqual(["KB and"]);
  });
});

describe("inline codes do not fragment", () => {
  it("keeps one XLIFF span around x, ph, bpt and ept codes", () => {
    const raw =
      '<xliff version="1.2"><file source-language="en"><body><trans-unit id="1"><source>Click <x id="1"/>here <bpt id="2">&lt;b&gt;</bpt>to<ept id="2">&lt;/b&gt;</ept> go</source><note>n</note></trans-unit></body></file></xliff>';
    expect(view(xliffExtractor.extract(raw).spans)).toEqual([["Click here to go", "en"]]);
  });
  it("pins how codes meet text: glued, one space, kept punctuation", () => {
    const t = (inner: string) =>
      xliffExtractor
        .extract(
          `<xliff version="1.2"><file source-language="en"><body><trans-unit id="1"><source>${inner}</source></trans-unit></body></file></xliff>`,
        )
        .spans.map((s) => s.text);
    expect(t("Click<x id='1'/>here")).toEqual(["Clickhere"]);
    expect(t("Click <x id='1'/> here")).toEqual(["Click here"]);
    expect(t("Hello <ph id='1'>{0}</ph>, bye")).toEqual(["Hello , bye"]);
  });
  it("breaks the span at a line-break code", () => {
    const raw =
      '<xliff version="1.2"><file source-language="en"><body><trans-unit id="1"><source>Line one<x id="1" ctype="lb"/>line two<x id="2" ctype="bold"/>more</source></trans-unit></body></file></xliff>';
    expect(xliffExtractor.extract(raw).spans.map((s) => s.text)).toEqual([
      "Line one",
      "line twomore",
    ]);
  });
  it("reads TMX sub text inside bpt and ept as part of the segment", () => {
    const raw =
      '<tmx version="1.4"><body><tu><tuv xml:lang="en"><seg>Click <bpt i="1">&lt;a&gt;<sub>Menu</sub></bpt> now<ept i="1">&lt;/a&gt;</ept></seg></tuv></tu></body></tmx>';
    expect(view(tmxExtractor.extract(raw).spans)).toEqual([["Click Menu now", "en"]]);
  });
});

describe("resx WinForms values", () => {
  it("skips designer names, type-qualified values, sizes and booleans", () => {
    const raw = `<root>
<data name="&gt;&gt;button1.Name"><value>button1</value></data>
<data name="&gt;&gt;button1.Type"><value>System.Windows.Forms.Button, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value></data>
<data name="$this.Name"><value>Form1</value></data>
<data name="button1.Location"><value>12, 34</value></data>
<data name="button1.Size"><value>75, 23</value></data>
<data name="button1.TabIndex"><value>0</value></data>
<data name="button1.Visible"><value>True</value></data>
<data name="X"><value>System.Drawing.Point, System.Drawing, Version=4.0.0.0, Culture=neutral</value></data>
<data name="button1.Text"><value>Save &amp; close</value></data>
<data name="Greeting"><value>Hello, world</value></data>
</root>`;
    expect(resxExtractor.extract(raw).spans.map((s) => s.text)).toEqual([
      "Save & close",
      "Hello, world",
    ]);
  });
});

describe("xml attribute and role rules", () => {
  const ex = createXmlExtractor({
    id: "cfg",
    kinds: ["cfg"],
    rules: [
      { path: "img", attrs: ["alt", "title"], role: "caption" },
      { path: "heading", role: "label" },
    ],
  });
  it("extracts listed attributes as their own spans, in document order, with roles", () => {
    const raw = '<p>See <img alt="A &amp; B" title="T"/> now <heading>Top</heading></p>';
    const spans = ex.extract(raw).spans;
    expect(spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "See"],
      ["caption", "A & B"],
      ["caption", "T"],
      ["prose", "now"],
      ["label", "Top"],
    ]);
    const a = spans[1];
    expect(raw.slice(...(a?.map.rangeToRaw([2, 3]) ?? [0, 0]))).toBe("&amp;");
    expect(raw.slice(...(a?.raw ?? [0, 0]))).toBe("A &amp; B");
    expect(raw.slice(...(spans[2]?.raw ?? [0, 0]))).toBe("T");
  });
  it("leaves roles off the other extractors' spans", () => {
    expect(xmlExtractor.extract("<r>a</r>").spans[0]?.role).toBeUndefined();
    expect(jsonExtractor.extract('["a"]').spans[0]?.role).toBeUndefined();
  });
});

describe("json diagnostics, JSON Lines and raw newlines", () => {
  const t = (raw: string) => jsonExtractor.extract(raw).spans.map((s) => s.text);
  it("reports syntax errors and keeps the strings before them", () => {
    const raw = '{"a": "x", "b": ';
    const r = jsonExtractor.extract(raw);
    expect(r.spans.map((s) => s.text)).toEqual(["x"]);
    expect(r.diagnostics.length).toBeGreaterThan(0);
    expect(
      codes(r.diagnostics).every(([sev, code]) => sev === "error" && code === "json.syntax"),
    ).toBe(true);
    expect(jsonExtractor.extract('{"a": "x"}').diagnostics).toEqual([]);
  });
  it("reads every value of a JSON Lines file with exact offsets", () => {
    const raw = '{"a":"one"}\n{"b":["two"]}\r\n"three" "four"\n';
    const r = jsonExtractor.extract(raw);
    expect(r.spans.map((s) => s.text)).toEqual(["one", "two", "three", "four"]);
    expect(r.diagnostics).toEqual([]);
    expect(raw.slice(...(r.spans[3]?.raw ?? [0, 0]))).toBe("four");
  });
  it("ends a string at a raw newline when the next line starts a value, so later lines survive", () => {
    const raw = '{"a":"line one\n{"b":"two"}\n{"c":"three"}\n';
    const r = jsonExtractor.extract(raw);
    expect(r.spans.map((s) => s.text)).toEqual(["line one", "two", "three"]);
    expect(r.spans.some((s) => s.text.includes("{"))).toBe(false);
    expect(r.diagnostics.map((d) => d.code)).toContain("json.raw-newline");
    expect(raw.slice(...(r.spans[1]?.raw ?? [0, 0]))).toBe("two");
    const r2 = jsonExtractor.extract('{"a":"x"}\n{"b":"two\n{"c":"three"}\n{"d":"four"}\n');
    expect(r2.spans.map((s) => s.text)).toEqual(["x", "two", "three", "four"]);
  });
  it("keeps a raw newline inside a string, with a warning at the newline", () => {
    const raw = '{"a":"x\ny","b":"z"}';
    const r = jsonExtractor.extract(raw);
    expect(r.spans.map((s) => s.text)).toEqual(["x\ny", "z"]);
    expect(codes(r.diagnostics)).toEqual([["warning", "json.raw-newline"]]);
    expect(r.diagnostics[0]?.raw).toEqual([raw.indexOf("\n"), raw.indexOf("\n") + 1]);
    expect(t('{"a":"p\r\nq"}')).toEqual(["p\r\nq"]);
  });
});
