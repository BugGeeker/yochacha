/// <reference types="vite/client" />
import {
  PDFDataRangeTransport,
  getDocument,
  GlobalWorkerOptions,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
GlobalWorkerOptions.workerSrc = worker;
const root = import.meta.env.DEV ? "/node_modules/pdfjs-dist/" : "/assets/pdf/";
function local(file: File) {
  const range = new PDFDataRangeTransport(file.size, null);
  let closed = false;
  range.abort = () => {
    closed = true;
  };
  range.requestDataRange = (begin, end) => {
    void file
      .slice(begin, end)
      .arrayBuffer()
      .then((bytes) => {
        if (!closed) range.onDataRange(begin, new Uint8Array(bytes));
      });
  };
  return { range, length: file.size };
}
export function openPdf(source: string | File) {
  return getDocument({
    ...(typeof source === "string" ? { url: source } : local(source)),
    isEvalSupported: false,
    disableStream: true,
    disableAutoFetch: true,
    rangeChunkSize: 524288,
    cMapUrl: root + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: root + "standard_fonts/",
    wasmUrl: root + "wasm/",
    enableXfa: false,
    stopAtErrors: true,
  });
}
