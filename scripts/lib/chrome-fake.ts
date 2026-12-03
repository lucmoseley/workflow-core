import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { writeFakeBin } from "./fake-bin.ts";
import { shellQuote } from "./sh-quote.mts";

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

export const untilLauncherExits = (child: ChildProcess) => once(child, "exit");
