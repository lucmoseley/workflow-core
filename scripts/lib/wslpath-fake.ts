import { writeFakeBin } from "./fake-bin.ts";

export const writeWslpath = (dir: string) =>
	writeFakeBin(dir, "wslpath", `printf '%s' "$2"`);
