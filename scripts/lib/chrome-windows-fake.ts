import fs from "node:fs";
import path from "node:path";
import { writeFakeBin } from "./fake-bin.ts";
import { shellQuote } from "./sh-quote.mts";
import { writeWslpath } from "./wslpath-fake.ts";

export interface FakeWindow {
	hwnd: number;
	title: string;
	app: string;
}

export function buildFakeDesktop(dir: string) {
	const file = path.join(dir, "desktop.json");
	const script = path.join(dir, "fake-powershell.js");
	const writePowershell = ({ refusedWith }: { refusedWith?: number } = {}) => {
		fs.writeFileSync(
			script,
			`const fs = require("node:fs");
const FILE = ${JSON.stringify(file)};
const REFUSED = ${JSON.stringify(refusedWith ?? null)};
const relayed = process.argv[process.argv.indexOf("-Argv") + 1];
const argv = JSON.parse(Buffer.from(relayed, "base64").toString("utf8"));
const [act, ...hwnds] = argv.slice(argv.indexOf("-File") + 2);
const flag = (name) => argv[argv.indexOf(name) + 1];
let windows = JSON.parse(fs.readFileSync(FILE, "utf8"));
const reply = {};
if (act === "open") {
	const hwnd = 1 + Math.max(0, ...windows.map((w) => w.hwnd));
	reply.wasRunning = windows.length > 0;
	reply.exit = REFUSED;
	reply.opened = REFUSED === null
		? { hwnd, title: flag("-Url"), app: flag("-App") }
		: null;
	if (reply.opened) windows.push(reply.opened);
	fs.writeFileSync(FILE, JSON.stringify(windows));
}
if (act === "close") {
	windows = windows.filter((w) => !hwnds.includes(String(w.hwnd)));
	fs.writeFileSync(FILE, JSON.stringify(windows));
}
console.log(JSON.stringify({ ...reply, processes: 9, windows }));
`,
		);
		return writeFakeBin(
			path.join(dir, "bin"),
			"powershell",
			`exec node ${shellQuote(script)} "$@"`,
		);
	};
	return {
		file,
		read: (): FakeWindow[] => JSON.parse(fs.readFileSync(file, "utf8")),
		write: (windows: FakeWindow[]) =>
			fs.writeFileSync(file, JSON.stringify(windows)),
		writePowershell,
		buildEnv(profiles: Record<string, { user_name?: string }>) {
			const state = path.join(
				dir,
				"users/me/AppData/Local/Google/Chrome/User Data/Local State",
			);
			fs.mkdirSync(path.dirname(state), { recursive: true });
			fs.writeFileSync(
				state,
				JSON.stringify({ profile: { info_cache: profiles } }),
			);
			return {
				BROWSER_GUARD_WINDOWS_USERS: path.join(dir, "users"),
				WFC_POWERSHELL: writePowershell(),
				WFC_REPO_ROOT: dir,
				WFC_WSLPATH: writeWslpath(path.join(dir, "bin")),
			};
		},
	};
}
