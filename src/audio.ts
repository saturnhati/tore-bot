import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config";

const execFileAsync = promisify(execFile);

export async function oggToWav(buffer: Buffer): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tore-audio-"));
  try {
    const input = path.join(dir, "input.ogg");
    const output = path.join(dir, "output.wav");
    fs.writeFileSync(input, buffer);
    await execFileAsync(config.opusdecBin, ["--quiet", input, output], {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return fs.readFileSync(output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
