import { readFile } from "fs/promises";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { lookupIn, type LookupResult, type ParibhashaData } from "./lexicon.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

let paribhashaCache: ParibhashaData | null = null;

async function loadParibhasha(): Promise<ParibhashaData> {
  paribhashaCache ??= JSON.parse(
    await readFile(join(__dirname, "paribhasha.json"), "utf-8"),
  ) as ParibhashaData;
  return paribhashaCache;
}

export async function lookupWord(
  searchTerm: string,
  options: { exactOnly?: boolean; maxRelated?: number } = {},
): Promise<LookupResult> {
  return lookupIn(await loadParibhasha(), searchTerm, options);
}
