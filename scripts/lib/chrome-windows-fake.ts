import fs from "node:fs";
import path from "node:path";
import { writeFakeBin } from "./fake-bin.ts";
import { shellQuote } from "./sh-quote.mts";

export interface FakeWindow {
	hwnd: number;
	title: string;
	app: string;
}

export function buildFakeDesktop(dir: string) {
	const file = path.join(dir, "desktop.json");
	const script = path.join(dir, "fake-powershell.js");
	return {
		file,
		read: (): FakeWindow[] => JSON.parse(fs.readFileSync(file, "utf8")),
		write: (windows: FakeWindow[]) =>
			fs.writeFileSync(file, JSON.stringify(windows)),
		writePowershell() {
			fs.writeFileSync(
				script,
				`const fs = require("node:fs");
const FILE = ${JSON.stringify(file)};
const relayed = process.argv[process.argv.indexOf("-Argv") + 1];
const argv = JSON.parse(Buffer.from(relayed, "base64").toString("utf8"));
const [act, ...hwnds] = argv.slice(argv.indexOf("-File") + 2);
let windows = JSON.parse(fs.readFileSync(FILE, "utf8"));
if (act === "close") {
	windows = windows.filter((w) => !hwnds.includes(String(w.hwnd)));
	fs.writeFileSync(FILE, JSON.stringify(windows));
}
console.log(JSON.stringify({ processes: 9, windows }));
`,
			);
			return writeFakeBin(
				path.join(dir, "bin"),
				"powershell",
				`exec node ${shellQuote(script)} "$@"`,
			);
		},
	};
}
