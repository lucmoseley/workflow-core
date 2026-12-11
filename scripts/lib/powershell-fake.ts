import path from "node:path";
import { writeFakeBin } from "./fake-bin.ts";
import { shellQuote } from "./sh-quote.mts";

export function writePowershell(dir: string) {
	const calls = path.join(dir, "powershell-calls");
	return {
		bin: writeFakeBin(
			dir,
			"powershell.exe",
			`printf '%s\\n' "$*" >>${shellQuote(calls)}
case "$*" in *" -Check") echo ok; exit 0;; esac
[ "$2" = -Command ] && { eval "\${3#& }" || exit 1; }`,
		),
		calls,
	};
}
