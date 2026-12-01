/* #6133 */
import fs from "node:fs";
import path from "node:path";
import { writeFakeBin } from "./fake-bin";
import { shellQuote } from "./sh-quote.js";

const argLog = (dir: string) => path.join(dir, "chrome-args.log");

export const writeFakeChrome = (dir: string, exit: number) =>
	writeFakeBin(
		dir,
		"chrome",
		`echo "$@" >> ${shellQuote(argLog(dir))}\nexit ${exit}`,
	);

export const readChromeLaunches = (dir: string): string[] =>
	fs.existsSync(argLog(dir))
		? fs.readFileSync(argLog(dir), "utf8").trim().split("\n")
		: [];
