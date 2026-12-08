import { describe, expect, it } from "vitest";
import { isCodeShaped, looksLikeCode, looksLikeProse } from "../src/code-prose.ts";
import { literalUnits, stripHtmlTags } from "../src/code-units.ts";

/** A filter may drop text only when it is near-certainly not prose: every line below is prose and must survive. */
const PROSE_COMMENTS = [
  "for example:",
  "if needed:",
  "with defaults:",
  "for each file:",
  "try again:",
  "else:",
  "class names:",
  "import the data from the server",
  "import data",
  "from the user",
  "from the cache or disk",
  "from here on we assume x",
  "using the cache;",
  "Returns the total;",
  "Note: this is not thread-safe;",
  "Placeholders are {name} and {count}",
  "Format is {year}-{month}",
  "Replaced by {user}",
  "Hello {world}",
  "call foo() to reset the counter.",
  "use the helper (see below)",
  "TODO fix this later",
  "return the value to the caller",
  "if the user cancels we stop",
  "Total = sum of parts.",
  "for users in the directory:",
  "see section 3.2 of the spec;",
  "the retry count (default 3) is read from config;",
  "workaround for the Safari bug (see issue 12);",
  "note: arrays [0] and [1] are swapped here;",
  "A -> B means A calls B (transitively);",
  "using the cache (if enabled);",
  "(a, b) pairs are sorted by key;",
  "TODO(alice): handle the timeout case;",
  "note (important): never call this twice;",
  "see [the spec] for the details;",
];

/** One real statement per rule of CODE_LINE (and the shapes each rule accepts). */
const CODE_COMMENTS = [
  "}", // closer only
  "});",
  "} else {", // closer opening a block
  "foo(bar);", // `;` with brackets
  "x = 1;",
  "console.log(value);",
  "this.items.push(item);",
  "await client.send(msg);",
  "const x = foo(bar);",
  "let f = a => a;",
  "return total;",
  "break;",
  "if (x > 1) {", // control header
  "for (let i = 0; i < n; i++) {",
  "else {",
  "try {",
  "function run(a, b) {",
  "class Foo {",
  "if x == 1:",
  "elif len(items) > 0:",
  "while count(x) < 3:",
  "def run(self, a):",
  "class Foo(Base):",
  "for i in range(10):",
  "import os.path", // imports
  "import os.path as p",
  "import numpy as np",
  "import React from 'react'",
  "import { a, b } from './x'",
  "from os.path import join",
  "using System.Linq;",
  "use std::io::Read;",
  "print(x)", // call
  "obj.method(a, b)",
  "x = foo(bar)", // assignment
  "total += compute(1)",
  'name = "abc"',
  "items[0] = 5",
];

describe("looksLikeCode (commented-out code)", () => {
  it.each(PROSE_COMMENTS)("keeps prose: %s", (line) => {
    expect(looksLikeCode(line)).toBe(false);
  });
  it.each(CODE_COMMENTS)("drops code: %s", (line) => {
    expect(looksLikeCode(line)).toBe(true);
  });
  it("counts else:/try: as code only beside statements", () => {
    expect(looksLikeCode("try:\n  x = foo(1)\nfinally:\n  close(x)")).toBe(true);
    expect(looksLikeCode("else:")).toBe(false);
  });
  it("needs every line to be code", () => {
    expect(looksLikeCode("x = foo(bar);\nthis resets the counter")).toBe(false);
    expect(looksLikeCode("if (x) {\n  y = 2;\n}")).toBe(true);
  });
});

describe("isCodeShaped (strings)", () => {
  const dropped = [
    "SELECT name FROM users WHERE id = 1",
    "SELECT * FROM t",
    "INSERT INTO users (a, b) VALUES (1, 2)",
    "INSERT INTO users VALUES (1, 2)",
    "UPDATE users SET name = 'x' WHERE id = 1",
    "DELETE FROM users WHERE id = 1",
    "DELETE FROM users",
    "CREATE TABLE users (id int)",
    "ALTER TABLE users ADD COLUMN x int",
    "DROP TABLE IF EXISTS users",
    "CREATE INDEX ix ON t (a)",
    "Content-Type: application/json",
    "Cache-Control: no-cache, no-store",
    "Set-Cookie: sid=abc123; HttpOnly",
    "Authorization: Bearer abc123",
    "Accept: text/html",
    "X-Request-Id: 42",
    "application/json, text/plain",
    "text/html; charset=utf-8",
    "image/png",
    "text/*, image/*",
  ];
  const kept = [
    "Select a file from the list",
    "SELECT your language from the list",
    "Update your settings now",
    "UPDATE the record when you are ready",
    "DELETE FROM the queue is not allowed",
    "ALTER TABLE statement failed",
    "DROP TABLE of contents",
    "INSERT INTO the slot",
    "Re-enter: the password does not match",
    "Re-run: the tests failed again",
    "Connection-Reset: please try again later",
    "Set-Cookie: session expired, please log in",
    "Auto-save: your changes are kept",
    "Note: the file is saved",
    "Cannot open image/png files here",
    "Supported types: text/plain, application/json",
    "Choose a file of type image/png or image/jpeg",
    "Copy the text/image to the clipboard",
    "Upload audio/video files",
  ];
  it.each(dropped)("drops: %s", (s) => {
    expect(isCodeShaped(s)).toBe(true);
  });
  it.each(kept)("keeps: %s", (s) => {
    expect(isCodeShaped(s)).toBe(false);
    expect(looksLikeProse(s)).toBe(true);
  });
});

describe("stripHtmlTags", () => {
  const strip = (s: string) =>
    stripHtmlTags(literalUnits(s, 0, s.length))
      .map((u) => u.text)
      .join("");
  it.each([
    ["<div class='x'>Hello world</div>", "Hello world"],
    ["Press <kbd>Ctrl</kbd> to continue", "Press Ctrl to continue"],
    ["<p>Save <b>all</b> files</p>", "Save all files"],
    ["a<br/>b", "ab"],
  ])("tags are markup: %s", (s, want) => {
    expect(strip(s)).toBe(want);
  });
  it.each([
    "Value must be a<b and c>d",
    "Use the <select> element",
    "Vector<int> of things",
    "Use <b and c> here",
  ])("stays text: %s", (s) => {
    expect(strip(s)).toBe(s);
  });
});
