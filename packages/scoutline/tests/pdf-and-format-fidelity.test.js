import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as zlib from "node:zlib";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

import {
  isPdfBuffer,
  extractPdfText,
  repairPdf,
} from "../dist/lib/pdf.js";
import { read } from "../dist/commands/read.js";
import { createFakeReaderCapability } from "./helpers/fake-adapter.js";
import { runProcess } from "./helpers/run-process.js";
import { withTempDir } from "./helpers/temp-dir.js";

describe("PDF Text Extraction & Format Fidelity", () => {
  describe("isPdfBuffer", () => {
    it("identifies valid PDF buffers", () => {
      const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj");
      assert.equal(isPdfBuffer(pdf), true);
      assert.equal(isPdfBuffer(Buffer.from("<html>Hello</html>")), false);
    });

    it("rejects non-PDF buffers that merely contain %PDF- in the middle", () => {
      const htmlWithPdfMarker = Buffer.from("<html><body>Check out this %PDF-1.4 spec</body></html>");
      assert.equal(isPdfBuffer(htmlWithPdfMarker), false);
    });
  });

  describe("extractPdfText (Pure Node fallback)", () => {
    it("extracts text from uncompressed PDF content streams", async () => {
      const pdfString = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 50 >>
stream
BT
72 712 Td
(Hello Evidentiary PDF World!) Tj
ET
endstream
endobj
xref
0 5
0000000000 65535 f 
trailer
<< /Size 5 /Root 1 0 R >>
startxref
250
%%EOF`;

      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Hello Evidentiary PDF World!/);
    });

    it("extracts text from FlateDecode compressed streams", async () => {
      const contentStream = "BT 100 700 Td (Deflated PDF Stream Content) Tj ET";
      const compressed = zlib.deflateSync(Buffer.from(contentStream, "latin1"));

      const pdfHeader = Buffer.from(`%PDF-1.4
1 0 obj
<< /Type /Catalog >>
endobj
2 0 obj
<< /Filter /FlateDecode /Length ${compressed.length} >>
stream\n`, "latin1");

      const pdfFooter = Buffer.from(`\nendstream
endobj
trailer
<< /Size 3 >>
startxref
150
%%EOF`, "latin1");

      const fullPdf = Buffer.concat([pdfHeader, compressed, pdfFooter]);
      const text = await extractPdfText(fullPdf);
      assert.match(text, /Deflated PDF Stream Content/);
    });

    it("extracts text from TJ array operator with hex and kerning", async () => {
      const pdfString = `%PDF-1.4
1 0 obj
<< /Length 80 >>
stream
BT
[(Part1 ) -50 (Part2 ) <414243>] TJ
ET
endstream
endobj`;

      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Part1 Part2 ABC/);
    });

    it("extracts text with signed Td/TD operands and double quote operator", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 120 >>\nstream\nBT\n(Line 1) Tj\n0 -16 Td\n(Line 2) Tj\n(Line 3) "\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Line 1/);
      assert.match(text, /Line 2/);
      assert.match(text, /Line 3/);
    });

    it("does not truncate BT block when literal string contains ET", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 120 >>\nstream\nBT\n(see ET for details) Tj\n(second line) Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /see ET for details/);
      assert.match(text, /second line/);
    });

    it("extracts text with double-quote operator with 2 numeric operands", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 120 >>\nstream\nBT\n0 0 (Heading text) "\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Heading text/);
    });

    it("extracts FlateDecode stream with nested DecodeParms dictionary", async () => {
      const streamContent = Buffer.from("BT\n(Nested Dict Text) Tj\nET\n");
      const compressed = zlib.deflateSync(streamContent);
      const prefix = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /DecodeParms << /Columns 4 >> /Length ${compressed.length} >>\nstream\n`);
      const suffix = Buffer.from("\nendstream\nendobj\n");
      const buffer = Buffer.concat([prefix, compressed, suffix]);
      const text = await extractPdfText(buffer);
      assert.match(text, /Nested Dict Text/);
    });

    it("decodes 2-byte Identity-H and UTF-16BE hex strings", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 100 >>\nstream\nBT\n<00480069> Tj\n<FEFF0057006F0072006C0064> Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Hi/);
      assert.match(text, /World/);
    });

    it("extracts literal strings with escaped parentheses in quote operators", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 120 >>\nstream\nBT\n(prefix \\(suffix\\)) '\n0 0 (a \\(b\\) c) "\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /prefix \(suffix\)/);
      assert.match(text, /a \(b\) c/);
    });

    it("extracts text containing balanced nested parentheses in Tj", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 80 >>\nstream\nBT\n(Chapter (draft)) Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Chapter \(draft\)/);
    });

    it("ignores BT ... ET blocks inside comments and metadata literals", async () => {
      // The fake literal ALSO appears inside the stream (outside any
      // BT/ET block) so the doesNotMatch assertion is non-vacuous: a
      // scanner that read string contents as operators would extract it.
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Title (BT Fake Title ET) /Length 120 >>\nstream\n% BT Stale Comment Text ET\nBT\n(Actual Visible Text) Tj\nET\n(BT Fake Title ET) Tj\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Actual Visible Text/);
      assert.doesNotMatch(text, /Fake Title/);
      assert.doesNotMatch(text, /Stale Comment Text/);
    });

    it("extracts literal strings with multiple nested parenthesis levels", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 80 >>\nstream\nBT\n(outer (mid (deep)) text) Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /outer \(mid \(deep\)\) text/);
    });

    it("extracts hex-string operands for the quote operators", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 80 >>\nstream\nBT\n<0048 0069> '\n0 0 <0057 006F 0072> "\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Hi/);
      assert.match(text, /Wor/);
    });

    it("recognizes signed and leading-dot numeric operands for Td", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 120 >>\nstream\nBT\n-.5 4. Td (Line A) Tj\n0 -12.5 Td (Line B) Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Line A/);
      assert.match(text, /Line B/);
    });

    it("does not inject a space between successive Tj operands", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 80 >>\nstream\nBT\n(Hello) Tj (World) Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /HelloWorld/);
    });

    it("still serves best-effort text for unmappable CID hex when no external tool exists", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 80 >>\nstream\nBT\n<90A190A2> Tj\nET\nendstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.equal(typeof text, "string");
      assert.ok(text.length > 0, "low-confidence pure text must not be dropped when pdftotext is absent");
    });

    it("does not truncate a stream whose data contains an embedded endstream sequence", async () => {
      // The fixture embeds a REAL line-start `endstream` token inside
      // the content (per review): the naive truncate-at-first-match
      // behavior would lose everything after it.
      const content = "BT\n(Before endstream) Tj\nendstream\n(After) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Before endstream/);
      assert.match(text, /After/);
    });

    it("does not expose text from non-content streams (embedded image bytes)", async () => {
      const imageBytes = "BT\n(Hidden Image Payload Text) Tj\nET\n";
      const pageContent = "BT\n(Real Page Text) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /Length ${imageBytes.length} >>\nstream\n${imageBytes}endstream\nendobj\n2 0 obj\n<< /Length ${pageContent.length} >>\nstream\n${pageContent}endstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.doesNotMatch(text, /Hidden Image Payload/, "image stream bytes must not surface as document text");
      assert.match(text, /Real Page Text/);
    });

    it("marks unsupported filter chains low-confidence instead of silently skipping them", async () => {
      const a85Body = "<~87cURD]f~>";
      const pageContent = "BT\n(Visible Text) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Filter [/ASCII85Decode /FlateDecode] /Length ${a85Body.length} >>\nstream\n${a85Body}endstream\nendobj\n2 0 obj\n<< /Length ${pageContent.length} >>\nstream\n${pageContent}endstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Visible Text/, "other streams still parse when one filter chain is unsupported");
    });

    it("detects ObjStm when a comment precedes the object dictionary", async () => {
      const pdfString = `%PDF-1.5\n1 0 obj\n% generator note before the dict\n<< /Type /ObjStm >>\nstream\n...\nendstream\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const repaired = await repairPdf(buffer);
      assert.equal(repaired.toString("latin1"), pdfString, "repair must be skipped despite the leading comment");
    });

    it("resolves indirect /Length so embedded endstream tokens cannot truncate", async () => {
      const content = "BT\n(Before ind-endstream) Tj\nendstream\n(After ind) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 5 0 R >>\nstream\n${content}endstream\nendobj\n5 0 obj\n${content.length}\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Before ind-endstream/);
      assert.match(text, /After ind/);
    });

    it("dictionary marker lookalikes inside strings do not misclassify streams", async () => {
      const content2 = "BT\n(Real Content) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Title (fake /Subtype /Image noise) /Length ${content2.length} >>\nstream\n${content2}endstream\nendobj\n2 0 obj\n<< /Title (fake /Filter /ASCII85Decode) /Length 0 >>\nstream\nendstream\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Real Content/, "string-embedded markers must not skip a real content stream");
    });

    it("extracts streams delimited by lone carriage-return line endings", async () => {
      const content = "BT\r(Old Mac Line Ending Text) Tj\rET\r";
      const pdfString = `%PDF-1.4\r1 0 obj\r<< /Length ${content.length} >>\rstream\r${content}endstream\rendobj\r`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Old Mac Line Ending Text/);
    });

    it("ignores indirect-length header lookalikes inside stream data", async () => {
      // The stream body contains a fake "5 0 obj" + integer BEFORE the
      // real object; the lexical lookup must resolve the real one, and
      // the real object carries a comment before its integer.
      const content = "BT\n(Real Text) Tj\n5 0 obj\n40\nendobj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 5 0 R >>\nstream\n${content}endstream\nendobj\n5 0 obj\n% comment before the integer\n${content.length}\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Real Text/, "the real indirect length must resolve (comment-tolerant), keeping the full stream");
    });

    it("ignores indirect-length headers behind embedded endstream tokens with fake objects", async () => {
      // The stream contains an embedded `endstream` BEFORE its declared
      // end, followed by a fake object header. The lexical length-validated
      // scan must skip the whole stream, never reading the fake header.
      const content = "BT\n(Fence Start) Tj\nendstream\n6 0 obj\n<<>>\nendobj\n(Fence End) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 5 0 R >>\nstream\n${content}endstream\nendobj\n5 0 obj\n% len\n${content.length}\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Fence Start/);
      assert.match(text, /Fence End/, "the /Length-declared extent must be honored past the embedded token");
    });

    it("treats stream tokens inside literal strings as plain text", async () => {
      const content2 = "BT\n(Real After Fake) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Title (fake stream\r token) /Length ${content2.length} >>\nstream\n${content2}endstream\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Real After Fake/, "a stream token inside a literal must not corrupt the interval");
    });

    it("handles BT blocks with many no-op numeric operators without unbounded stack growth", async () => {
      const noise = "0 0 Td\n".repeat(2000);
      const content3 = `BT\n${noise}(Survivor Text) Tj\nET\n`;
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length ${content3.length} >>\nstream\n${content3}endstream\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Survivor Text/);
    });

    it("ignores referenced-object lookalikes behind embedded endstream tokens inside indirect-length streams", async () => {
      // The stream body embeds `endstream` + a fake "5 0 obj <int>" that
      // WOULD validate against a further embedded token. The endobj-
      // terminated fallback keeps the lexical length-lookup skip over
      // the whole stream, so the REAL object 5 (after the stream) wins.
      const content = "BT\n(Guard Start) Tj\nendstream\n5 0 obj\n19\nendobj\nendstream\n5 0 obj\n40\nendobj\n(Guard End) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 5 0 R >>\nstream\n${content}endstream\nendobj\n5 0 obj\n${content.length}\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Guard Start/);
      assert.match(text, /Guard End/, "the real length object must win over the in-stream lookalike");
    });

    it("processes later streams when an earlier stream has no usable /Length", async () => {
      // Stream 1 has NO /Length: the endobj-terminated textual fallback
      // must bound it (a broken fallback swallows the rest of the file
      // and stream 2 is never visited). Mutation guard: on the
      // backspace-bug build, "Second Stream Text" disappears.
      const first = "BT\n(First Unlen Stream) Tj\nET\n";
      const second = "BT\n(Second Stream Text) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< >>\nstream\n${first}endstream\nendobj\n2 0 obj\n<< /Length ${second.length} >>\nstream\n${second}endstream\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /First Unlen Stream/);
      assert.match(text, /Second Stream Text/, "streams after a /Length-less stream must still be processed");
      // Repair observable: the textual fallback must bound stream 1 so
      // the lexical object scan still indexes objects AFTER it. On the
      // backspace-bug build the skip runs to EOF and object 2 vanishes
      // from the xref.
      const repaired = await repairPdf(buffer);
      const repairedStr = repaired.toString("latin1");
      const obj2Offset = pdfString.lastIndexOf("2 0 obj");
      assert.match(
        repairedStr,
        new RegExp(`${String(obj2Offset).padStart(10, "0")} 00000 n`),
        "objects after a /Length-less stream must still be indexed",
      );
    });

    it("indirect-length resolution wins over an embedded endobj-terminated endstream", async () => {
      // The embedded `endstream\nendobj` IS a valid textual-fallback
      // boundary: only the correctly resolved INDIRECT length (12 0 R
      // -> the real integer object after the stream) can preserve the
      // full extent. On a build where the direct lookahead backtracks
      // (`/Length 12 0 R` misread as a direct 1) or the in-stream
      // lookalike is selected, validation fails and the textual
      // fallback truncates at the embedded token — losing the tail.
      const content = "BT\n(Twelve Ref Start) Tj\nendstream\nendobj\n(Twelve Ref End) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 12 0 R >>\nstream\n${content}endstream\nendobj\n12 0 obj\n${content.length}\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.match(text, /Twelve Ref Start/);
      assert.match(text, /Twelve Ref End/, "only the indirect resolution keeps text past the embedded boundary");
    });

    for (const [label, delimiter] of [
      ["raw NUL (\\x00)", "\x00"],
      ["newline (control)", "\n"],
    ]) {
      it(`resolves indirect /Length when object header is preceded by ${label} (#669)`, async (t) => {
        // The embedded `endstream\nendobj` lets the textual fallback
        // truncate before ET, so only indirect /Length resolution via
        // findObjectHeaderOffset preserves the stream text. Pin PATH to
        // an empty dir so host pdftotext cannot mask a pure-Node failure.
        const content = "BT\n(Before nul) Tj\nendstream\nendobj\n(After nul) Tj\nET\n";
        const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 5 0 R >>\nstream\n${content}endstream\nendobj\n${delimiter}5 0 obj\n${content.length}\nendobj\n%%EOF\n`;
        const buffer = Buffer.from(pdfString, "latin1");
        const text = await withTempDir(t, async (emptyBinDir) => {
          const previousPath = process.env.PATH;
          process.env.PATH = emptyBinDir;
          try {
            return await extractPdfText(buffer);
          } finally {
            if (previousPath === undefined) delete process.env.PATH;
            else process.env.PATH = previousPath;
          }
        });
        assert.match(text, /Before nul/);
        assert.match(text, /After nul/, "indirect /Length must resolve past the embedded endstream/endobj boundary");
        assert.doesNotMatch(text, /no extractable text layer/);
      });
    }

    it("keeps best-effort text for non-ASCII literals when no external tool exists", async () => {
      const content = "BT\n(caf\\351 au lait) Tj\nET\n";
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj`;
      const buffer = Buffer.from(pdfString, "latin1");
      const text = await extractPdfText(buffer);
      assert.ok(text.length > 0, "high-byte literals degrade to best-effort, never dropped");
    });
  });

  describe("repairPdf (xref reconstruction)", () => {
    it("rebuilds xref table and trailer for damaged PDFs", async () => {
      const damagedPdf = Buffer.from(`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Count 0 >>
endobj
% missing xref and trailer completely!`, "latin1");

      const repaired = await repairPdf(damagedPdf);
      const repairedStr = repaired.toString("latin1");

      assert.match(repairedStr, /xref\n0 3/);
      assert.match(repairedStr, /trailer\n<< \/Size 3/);
      assert.match(repairedStr, /startxref/);
      assert.match(repairedStr, /%%EOF/);
    });

    it("points startxref directly at the xref keyword", async () => {
      const damagedPdf = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n`, "latin1");
      const repaired = await repairPdf(damagedPdf);
      const repairedStr = repaired.toString("latin1");
      const startxrefMatch = repairedStr.match(/startxref\n(\d+)\n%%EOF/);
      assert.ok(startxrefMatch, "repaired PDF must contain startxref");
      const offset = Number(startxrefMatch[1]);
      assert.equal(repaired.subarray(offset, offset + 4).toString("latin1"), "xref");
    });

    it("preserves exact byte offsets for objects located after stream bodies in repairPdf", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length 20 >>\nstream\n12345678901234567890\nendstream\nendobj\n2 0 obj\n<< /Type /Catalog >>\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const expectedOffsetObj2 = pdfString.indexOf("2 0 obj");
      const repaired = await repairPdf(buffer);
      const repairedStr = repaired.toString("latin1");
      const offsetStr = String(expectedOffsetObj2).padStart(10, "0");
      assert.match(repairedStr, new RegExp(`${offsetStr} 00000 n`));
    });

    it("safely handles giant object IDs without hanging", async () => {
      const hostilePdf = Buffer.from(`%PDF-1.4\n4000000000 0 obj\n<< /Type /Catalog >>\nendobj\n`, "latin1");
      const repaired = await repairPdf(hostilePdf);
      assert.ok(repaired instanceof Buffer);
    });

    it("preserves Encrypt and ID entries in repaired trailer", async () => {
      const damagedPdf = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 2 0 R /ID [<1234><5678>] >>\n%%EOF`, "latin1");
      const repaired = await repairPdf(damagedPdf);
      const repairedStr = repaired.toString("latin1");
      assert.match(repairedStr, /\/Encrypt 2 0 R/);
      assert.match(repairedStr, /\/ID \[<1234><5678>\]/);
    });

    it("skips pure reconstruction for PDFs containing ObjStm", async () => {
      const objStmPdf = Buffer.from(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm >>\nstream\n...\nendstream\nendobj\n`, "latin1");
      const repaired = await repairPdf(objStmPdf);
      const repairedStr = repaired.toString("latin1");
      assert.equal(repairedStr, objStmPdf.toString("latin1"));
    });

    it("does not treat /Type /ObjStm inside ordinary string data as an ObjStm object", async () => {
      const pdfString = `%PDF-1.5\n1 0 obj\n<< /Title (/Type /ObjStm lookalike) /Type /Catalog >>\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const repaired = await repairPdf(buffer);
      assert.match(repaired.toString("latin1"), /startxref/, "repair must proceed when no real ObjStm dictionary exists");
    });

    it("does not index object-like text inside stream bodies (embedded endstream + fake obj header)", async () => {
      const streamData = `BT (visible text) Tj ET\nendstream\n2 0 obj\n<< /Type /Pages >>\nendobj\n`;
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Length ${streamData.length} >>\nstream\n${streamData}endstream\nendobj\n3 0 obj\n<< /Type /Catalog >>\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const repaired = await repairPdf(buffer);
      const repairedStr = repaired.toString("latin1");
      const realObj3 = pdfString.lastIndexOf("3 0 obj");
      assert.match(repairedStr, new RegExp(`${String(realObj3).padStart(10, "0")} 00000 n`), "object 3 must be indexed");
      // The fake "2 0 obj" inside the stream data must NOT be indexed:
      // max id in the xref trailer is 3, and only one entry line per real
      // object exists — the fake would surface as a bogus offset for id 2.
      const fakeOffset = pdfString.indexOf("2 0 obj");
      assert.doesNotMatch(repairedStr, new RegExp(`${String(fakeOffset).padStart(10, "0")} 00000 n`), "fake object inside stream data must not enter the xref");
    });

    it("finds objects after a dictionary whose literal string contains delimiters", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Title (broken >> dict << lookalike) /Type /Catalog >>\nendobj\n2 0 obj\n<< /Type /Pages >>\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const repaired = await repairPdf(buffer);
      const repairedStr = repaired.toString("latin1");
      const realObj2 = pdfString.lastIndexOf("2 0 obj");
      assert.match(repairedStr, new RegExp(`${String(realObj2).padStart(10, "0")} 00000 n`), "object 2 must still be indexed when dict strings contain << >> delimiters");
    });

    it("detects /Type /ObjStm more than 512 bytes into the object dictionary", async () => {
      const pad = "/Filler (0123456789) ".repeat(60); // >512 bytes before /Type
      const pdfString = `%PDF-1.5\n1 0 obj\n<< ${pad} /Type /ObjStm >>\nstream\n...\nendstream\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const repaired = await repairPdf(buffer);
      assert.equal(repaired.toString("latin1"), pdfString, "repair must be skipped when a real ObjStm dictionary exists");
    });

    it("does not build xref entries from object-like text inside strings", async () => {
      const pdfString = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Title (fake 2 0 obj endobj noise) >>\nendobj\n2 0 obj\n<< /Type /Pages >>\nendobj\n`;
      const buffer = Buffer.from(pdfString, "latin1");
      const repaired = await repairPdf(buffer);
      const repairedStr = repaired.toString("latin1");
      // The REAL object-2 header is the last occurrence; the first sits
      // inside the /Title string and must never win.
      const realObj2Offset = pdfString.lastIndexOf("2 0 obj");
      const fakeObj2Offset = pdfString.indexOf("2 0 obj");
      assert.notEqual(realObj2Offset, fakeObj2Offset, "fixture must contain both a fake and a real header");
      const offsetStr = String(realObj2Offset).padStart(10, "0");
      assert.match(repairedStr, new RegExp(`${offsetStr} 00000 n`), "xref for object 2 must point at the real header, not the string copy");
    });
  });

  describe("read provider-normalized fidelity", () => {
    it("rejects removed byte-exact modes (--raw/--pdf/--pdf-repair) at validation time", async () => {
      const mockDeps = {
        capability: {},
        execution: {},
      };
      await assert.rejects(
        () => read("https://example.com/doc.pdf", { pdf: "text" }, mockDeps),
        (err) => err.code === "VALIDATION_ERROR" && /fetch/.test(err.message),
      );
      await assert.rejects(
        () => read("https://example.com/doc.pdf", { raw: true }, mockDeps),
        (err) => err.code === "VALIDATION_ERROR" && /fetch/.test(err.message),
      );
      await assert.rejects(
        () => read("https://example.com/doc.pdf", { pdfRepair: true }, mockDeps),
        (err) => err.code === "VALIDATION_ERROR" && /fetch/.test(err.message),
      );
    });

    it("reports provider content and contentFormat verbatim without client-side relabeling", async () => {
      const rawXml = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Sample Feed</title><entry><title>Entry 1</title></entry></feed>`;

      const { capability } = createFakeReaderCapability({
        apiKey: "fake-key",
        provider: "zai",
        fetch: {
          result: {
            url: "https://example.com/atom.xml",
            finalUrl: "https://example.com/atom.xml",
            title: "Atom Feed",
            content: rawXml,
            contentFormat: "markdown",
          },
        },
      });

      const mockDeps = {
        capability,
        execution: {
          cache: { get: async () => null, set: async () => {} },
          sleep: async () => {},
          random: () => 0.5,
        },
      };

      const result = await read("https://example.com/atom.xml", {}, mockDeps);
      assert.equal(result.kind, "data");
      const envelope = result.data;
      // The envelope reports the provider's own format claim verbatim;
      // read no longer relabels normalized content as "raw".
      assert.equal(envelope.contentFormat, "markdown");
      assert.equal(envelope.content, rawXml);
    });
  });

  describe("PDF indirect /Length object-header token boundary (#630)", () => {
    const sectionContent =
      "BT\n72 712 Td\n(Alpha Start) Tj\nendstream\nendobj\n0 -16 Td\n(Beta Tail) Tj\nET\n";
    const otherContent = "BT\n(Other Page Text) Tj\nET\n";

    function buildCollidingPdf({
      collisionHeader = "15 0 obj",
      includeCollision = true,
      includeSecondStream = true,
      leading = "",
    } = {}) {
      let body = `%PDF-1.4\n${leading}`;
      if (includeCollision) {
        body += `${collisionHeader}\n999999\nendobj\n`;
      }
      body += `1 0 obj\n<< /Length 5 0 R >>\nstream\n${sectionContent}endstream\nendobj\n`;
      body += `5 0 obj\n${sectionContent.length}\nendobj\n`;
      if (includeSecondStream) {
        body += `2 0 obj\n<< /Length ${otherContent.length} >>\nstream\n${otherContent}endstream\nendobj\n`;
      }
      return Buffer.from(body, "latin1");
    }

    // Pin PATH to an empty directory so the host's real pdftotext can
    // never mask a pure-Node extraction regression in the unit rows.
    async function extractWithoutExternalTools(t, buffer) {
      return withTempDir(t, async (emptyBinDir) => {
        const previousPath = process.env.PATH;
        process.env.PATH = emptyBinDir;
        try {
          return await extractPdfText(buffer);
        } finally {
          if (previousPath === undefined) delete process.env.PATH;
          else process.env.PATH = previousPath;
        }
      });
    }

    for (const collisionHeader of ["15 0 obj", "55 0 obj", "105 0 obj"]) {
      it(`matches the complete N G obj token when ${collisionHeader} precedes 5 0 obj`, async (t) => {
        const text = await extractWithoutExternalTools(t, buildCollidingPdf({ collisionHeader }));
        assert.match(text, /Alpha Start/);
        assert.match(text, /Beta Tail/);
        assert.match(text, /Other Page Text/);
        assert.doesNotMatch(text, /no extractable text layer/);
      });
    }

    it("extracts both embedded-boundary sections from the single-stream colliding variant", async (t) => {
      const text = await extractWithoutExternalTools(
        t,
        buildCollidingPdf({ includeSecondStream: false }),
      );
      assert.match(text, /Alpha Start/);
      assert.match(text, /Beta Tail/);
      assert.doesNotMatch(text, /no extractable text layer/);
    });

    it("rejects a 5 0 obj header suffix inside a longer alphanumeric token (x5 0 obj)", async (t) => {
      const text = await extractWithoutExternalTools(
        t,
        buildCollidingPdf({ includeCollision: false, leading: "x5 0 obj\n999999\nendobj\n" }),
      );
      assert.match(text, /Alpha Start/);
      assert.match(text, /Beta Tail/);
      assert.match(text, /Other Page Text/);
    });

    it("preserves full extraction when the longer colliding object is removed", async (t) => {
      const text = await extractWithoutExternalTools(t, buildCollidingPdf({ includeCollision: false }));
      assert.match(text, /Alpha Start/);
      assert.match(text, /Beta Tail/);
      assert.match(text, /Other Page Text/);
    });

    it("preserves extraction for healthy single-stream and multi-stream PDFs", async (t) => {
      const single = "BT\n(Healthy Single) Tj\nET\n";
      const multi1 = "BT\n(Healthy First) Tj\nET\n";
      const multi2 = "BT\n(Healthy Second) Tj\nET\n";
      const singlePdf = Buffer.from(
        `%PDF-1.4\n1 0 obj\n<< /Length ${single.length} >>\nstream\n${single}endstream\nendobj\n`,
        "latin1",
      );
      const multiPdf = Buffer.from(
        `%PDF-1.4\n1 0 obj\n<< /Length ${multi1.length} >>\nstream\n${multi1}endstream\nendobj\n2 0 obj\n<< /Length ${multi2.length} >>\nstream\n${multi2}endstream\nendobj\n`,
        "latin1",
      );
      const singleText = await extractWithoutExternalTools(t, singlePdf);
      const multiText = await extractWithoutExternalTools(t, multiPdf);
      assert.match(singleText, /Healthy Single/);
      assert.match(multiText, /Healthy First/);
      assert.match(multiText, /Healthy Second/);
    });

    const fakeStreamBody = "5 0 obj 999999\nendobj\n";
    const lexicallyHiddenLookalikes = [
      { label: "comment", leading: "% 5 0 obj 999999\n" },
      {
        label: "literal string",
        leading: "9 0 obj\n(5 0 obj 999999)\nendobj\n",
      },
      {
        label: "hex string",
        leading: "9 0 obj\n<5 0 obj 999999>\nendobj\n",
      },
      {
        label: "stream body",
        leading: `9 0 obj\n<< /Length ${fakeStreamBody.length} >>\nstream\n${fakeStreamBody}endstream\nendobj\n`,
      },
    ];

    for (const { label, leading } of lexicallyHiddenLookalikes) {
      it(`ignores a 5 0 obj header lookalike inside a ${label}`, async (t) => {
        const text = await extractWithoutExternalTools(
          t,
          buildCollidingPdf({ includeCollision: false, leading }),
        );
        assert.match(text, /Alpha Start/);
        assert.match(text, /Beta Tail/);
        assert.match(text, /Other Page Text/);
      });
    }

    async function withLoopbackPdf(pdfBytes, run) {
      const server = createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "application/pdf" });
        res.end(pdfBytes);
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const url = `http://127.0.0.1:${server.address().port}/doc.pdf`;
        return await run(url);
      } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    async function withFakePdftotextObserver(t, run) {
      return withTempDir(t, async (dir) => {
        const binDir = join(dir, "bin");
        await mkdir(binDir, { recursive: true });
        const markerPath = join(dir, "pdftotext-invoked");
        const observerPath = join(binDir, "pdftotext");
        await writeFile(
          observerPath,
          "#!/bin/sh\nprintf 'invoked\\n' >> \"$PDTOTEXT_OBSERVER_MARKER\"\nexit 1\n",
        );
        await chmod(observerPath, 0o755);
        return run({ binDir, markerPath });
      });
    }

    function fetchPdfArgs(url) {
      return ["fetch", url, "--pdf", "text", "-O", "json"];
    }

    const posixObserverTest = {
      skip: process.platform === "win32" ? "requires a POSIX shell observer for pdftotext" : false,
    };

    it(
      "fetch --pdf text extracts the colliding fixture through the compiled CLI without invoking pdftotext",
      posixObserverTest,
      async (t) => {
        await withFakePdftotextObserver(t, async ({ binDir, markerPath }) => {
          const result = await withLoopbackPdf(buildCollidingPdf(), (url) =>
            runProcess(fetchPdfArgs(url), {
              env: { PATH: binDir, PDTOTEXT_OBSERVER_MARKER: markerPath },
              timeoutMs: 15000,
            }),
          );
          assert.equal(result.code, 0, result.stderr);
          const parsed = JSON.parse(result.stdout);
          assert.equal(parsed.success, true);
          assert.match(parsed.data.content, /Alpha Start/);
          assert.match(parsed.data.content, /Beta Tail/);
          assert.match(parsed.data.content, /Other Page Text/);
          assert.equal(existsSync(markerPath), false, "pure Node path must not invoke pdftotext");
        });
      },
    );

    it(
      "fetch --pdf text keeps the non-colliding removal control intact through the compiled CLI",
      posixObserverTest,
      async (t) => {
        await withFakePdftotextObserver(t, async ({ binDir, markerPath }) => {
          const result = await withLoopbackPdf(buildCollidingPdf({ includeCollision: false }), (url) =>
            runProcess(fetchPdfArgs(url), {
              env: { PATH: binDir, PDTOTEXT_OBSERVER_MARKER: markerPath },
              timeoutMs: 15000,
            }),
          );
          assert.equal(result.code, 0, result.stderr);
          const parsed = JSON.parse(result.stdout);
          assert.equal(parsed.success, true);
          assert.match(parsed.data.content, /Alpha Start/);
          assert.match(parsed.data.content, /Beta Tail/);
          assert.match(parsed.data.content, /Other Page Text/);
          assert.equal(existsSync(markerPath), false, "pure Node path must not invoke pdftotext");
        });
      },
    );

    it(
      "fetch --pdf text invokes the observer on a low-confidence PDF (positive control)",
      posixObserverTest,
      async (t) => {
        await withFakePdftotextObserver(t, async ({ binDir, markerPath }) => {
          const lowConfidencePdf = Buffer.from(
            "%PDF-1.4\n1 0 obj\n<< /Length 60 >>\nstream\nBT\n<90A190A2> Tj\nET\nendstream\nendobj\n",
            "latin1",
          );
          const result = await withLoopbackPdf(lowConfidencePdf, (url) =>
            runProcess(fetchPdfArgs(url), {
              env: { PATH: binDir, PDTOTEXT_OBSERVER_MARKER: markerPath },
              timeoutMs: 15000,
            }),
          );
          assert.equal(result.code, 0, result.stderr);
          assert.equal(existsSync(markerPath), true, "observer must be invoked on a low-confidence PDF");
        });
      },
    );
  });
});
