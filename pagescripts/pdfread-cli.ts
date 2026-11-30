/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { readPDF } from "./pdfread";

const path = process.argv[2];
if (!path) {
  process.stderr.write("用法：bun pagescripts/pdfread-cli.ts <PDF 路径或 ->\n");
  process.exit(2);
}
try {
  const pdf = await readFile(path === "-" ? "/dev/stdin" : path);
  process.stdout.write(JSON.stringify(await readPDF(pdf)) + "\n");
} catch (error) {
  process.stderr.write(String(error) + "\n");
  process.exitCode = 1;
}
