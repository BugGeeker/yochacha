// Tiny deterministic fixture with real xref offsets. No external collection files.
export function pdf(pages = 6, padding = 0, compact = true, rotatePage = 0) {
  const kids = Array.from({ length: pages }, (_, i) => 4 + 2 * i + " 0 R");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + pages + " >>",
    "<< /Author (Studio Sample) >>",
  ];
  for (let i = 0; i < pages; i++) {
    const tones = [
      ["0.95 0.87 0.74", "0.82 0.34 0.21", "0.13 0.25 0.3"],
      ["0.67 0.78 0.73", "0.97 0.85 0.63", "0.13 0.32 0.34"],
      ["0.27 0.34 0.49", "0.9 0.62 0.45", "0.13 0.15 0.27"],
      ["0.95 0.73 0.6", "0.99 0.92 0.8", "0.42 0.19 0.25"],
      ["0.83 0.79 0.87", "0.96 0.93 0.83", "0.24 0.24 0.4"],
    ];
    const [sky, sun, ink] = tones[(i + pages) % tones.length];
    const x = 68 + (((pages + i * 3) * 41) % 160);
    const y = 205 + (((pages + i) * 33) % 96);
    const commands =
      [
        sky + " rg 0 0 300 440 re f",
        sun + " rg " + (x + 49) + " " + y + " m",
        [x + 49, y + 27, x + 27, y + 49, x, y + 49].join(" ") + " c",
        [x - 27, y + 49, x - 49, y + 27, x - 49, y].join(" ") + " c",
        [x - 49, y - 27, x - 27, y - 49, x, y - 49].join(" ") + " c",
        [x + 27, y - 49, x + 49, y - 27, x + 49, y].join(" ") + " c f",
        ink +
          " rg 0 0 m 0 " +
          (140 + (i % 4) * 24) +
          " l 50 215 105 160 160 179 c 230 202 240 152 300 186 c 300 0 l h f",
        sky + " RG 0.36 w",
        ...Array.from(
          { length: 36 },
          (_, j) =>
            "0 " +
            (20 + j * 4) +
            " m 90 " +
            (5 + j * 4) +
            " 170 " +
            (76 + j * 2) +
            " 300 " +
            (22 + j * 4) +
            " c S",
        ),
        ink + " rg 23 401 42 2 re f 23 395 19 1 re f",
        "",
      ].join("\n") +
      "%" +
      "x".repeat(Math.floor(padding / pages)) +
      "\n";
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 440] " +
        (i + 1 === rotatePage ? "/Rotate 90 " : "") +
        "/Resources << >> /Contents " +
        (5 + i * 2) +
        " 0 R >>",
      "<< /Length " +
        commands.length +
        " >>\nstream\n" +
        commands +
        "endstream",
    );
  }
  return encodePdf(objects, compact);
}

// Only text, with a standard font deliberately omitted from the PDF.
export function textPdf() {
  const commands = "BT /F1 20 Tf 12 30 Td (Library) Tj ET\n";
  return encodePdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 80] " +
      "/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 5 0 R >>",
    "<< /Length " + commands.length + " >>\nstream\n" + commands + "endstream",
  ]);
}

function encodePdf(objects, compact) {
  let file = "%PDF-1.4\n";
  // Keep the page tree together, separate from the much larger content streams.
  const entries = ["0000000000 65535 f "];
  const ids = objects.map((_, i) => i);
  if (compact)
    ids.sort(
      (a, b) => Number(a >= 4 && a % 2 === 0) - Number(b >= 4 && b % 2 === 0),
    );
  ids.forEach((i) => {
    const obj = objects[i];
    entries[i + 1] = String(file.length).padStart(10, "0") + " 00000 n ";
    file += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  });

  return Buffer.from(
    file +
      "xref\n0 " +
      entries.length +
      "\n" +
      entries.join("\n") +
      "\ntrailer\n<< /Size " +
      entries.length +
      " /Root 1 0 R /Info 3 0 R >>\nstartxref\n" +
      file.length +
      "\n%%EOF\n",
  );
}
