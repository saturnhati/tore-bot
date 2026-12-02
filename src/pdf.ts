import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config";

const execFileAsync = promisify(execFile);

export interface PdfPageImage {
  data: Buffer;
  mimeType: string;
}

async function withTempPdf<T>(
  buffer: Buffer,
  action: (input: string, dir: string) => Promise<T>,
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tore-pdf-"));
  try {
    const input = path.join(dir, "receipt.pdf");
    fs.writeFileSync(input, buffer);
    return await action(input, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function pdfToText(buffer: Buffer): Promise<string> {
  return withTempPdf(buffer, async (input) => {
    const { stdout } = await execFileAsync(config.pdftotextBin, ["-layout", input, "-"], {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
      encoding: "utf8",
    });
    return String(stdout).trim();
  });
}

export async function pdfToImages(buffer: Buffer, maxPages = 2): Promise<PdfPageImage[]> {
  return withTempPdf(buffer, async (input, dir) => {
    const prefix = path.join(dir, "page");
    await execFileAsync(
      config.pdftoppmBin,
      ["-png", "-r", "200", "-f", "1", "-l", String(maxPages), input, prefix],
      { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
    );

    const files = fs
      .readdirSync(dir)
      .filter((file) => /^page-\d+\.png$/i.test(file))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    return files.map((file) => ({
      data: fs.readFileSync(path.join(dir, file)),
      mimeType: "image/png",
    }));
  });
}
