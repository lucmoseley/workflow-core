import fs from "node:fs";
import path from "node:path";
import { writeFakeBin } from "./fake-bin.ts";
import { isStrings } from "./json-shape.mts";
import { shellQuote } from "./sh-quote.mts";
import { writeWslpath } from "./wslpath-fake.ts";

export interface FakeWindow {
	hwnd: number;
	title: string;
	app: string;
}

export interface FakeGroup {
	hwnd: number;
	id: string;
	kind: "open" | "saved";
	name: string;
	tabs: string[];
	isStuck?: boolean;
}

export const buildOpenGroup = (
	hwnd: number,
	id: string,
	...titles: string[]
): FakeGroup => ({
	hwnd,
	id,
	kind: "open",
	name: ` group ✅Claude – ${titles.length} tab${titles.length === 1 ? "" : "s"}, ${titles.map((t) => `•  ${t}`).join(", ")} – Expanded`,
	tabs: [],
});

export const buildSavedGroup = (
	hwnd: number,
	id: string,
	...tabs: string[]
): FakeGroup => ({
	hwnd,
	id,
	kind: "saved",
	name: " Claude group – Closed",
	tabs,
});

export function buildFakeDesktop(dir: string) {
	const file = path.join(dir, "desktop.json");
	const groupsFile = path.join(dir, "groups.json");
	const callsFile = path.join(dir, "powershell-calls.jsonl");
	const script = path.join(dir, "fake-powershell.js");
	const writePowershell = ({
		refusedWith,
		quitsUnshown = false,
		restored = [],
		opensLate = false,
	}: {
		refusedWith?: number;
		quitsUnshown?: boolean;
		restored?: FakeWindow[];
		opensLate?: boolean;
	} = {}) => {
		fs.writeFileSync(
			script,
			`const fs = require("node:fs");
const FILE = ${JSON.stringify(file)};
const CALLS = ${JSON.stringify(callsFile)};
const GROUPS = ${JSON.stringify(groupsFile)};
const REFUSED = ${JSON.stringify(refusedWith ?? null)};
const RESTORED = ${JSON.stringify(restored)};
const OPENS_LATE = ${JSON.stringify(opensLate)};
const QUITS_UNSHOWN = ${JSON.stringify(quitsUnshown)};
const relayed = process.argv[process.argv.indexOf("-Argv") + 1];
const argv = JSON.parse(Buffer.from(relayed, "base64").toString("utf8"));
const [file, act, ...hwnds] = argv.slice(argv.indexOf("-File") + 1);
fs.appendFileSync(CALLS, JSON.stringify(argv) + "\\n");
const flag = (name) => argv[argv.indexOf(name) + 1];
let windows = JSON.parse(fs.readFileSync(FILE, "utf8"));
const countProcesses = () => (QUITS_UNSHOWN && windows.length === 0 ? 0 : 9);
if (file.endsWith("chrome-groups.ps1")) {
	const state = fs.existsSync(GROUPS)
		? JSON.parse(fs.readFileSync(GROUPS, "utf8"))
		: { groups: [], hasBar: true };
	if (act === "read") {
		const shown = hwnds.join(",").split(",").map(Number);
		const groups = state.groups.filter((g) => shown.includes(g.hwnd));
		console.log(JSON.stringify({ groups, bars: state.hasBar ? hwnds.map((p) => Number(p.split(",")[0])) : [] }));
	} else {
		const isAsked = (g) => hwnds.includes(g.hwnd + ":" + g.id);
		const gone = state.groups.filter((g) => isAsked(g) && !g.isStuck);
		const groups = state.groups.filter((g) => !gone.includes(g));
		fs.writeFileSync(GROUPS, JSON.stringify({ ...state, groups }));
		const blank = gone
			.filter((g) => g.kind === "open" && !groups.some((o) => o.hwnd === g.hwnd))
			.map((g) => g.hwnd);
		for (const w of windows) if (blank.includes(w.hwnd)) w.title = "New tab - Google Chrome";
		fs.writeFileSync(FILE, JSON.stringify(windows));
		console.log(JSON.stringify({ left: groups.filter(isAsked).map((g) => g.hwnd + ":" + g.id), blank }));
	}
	process.exit(0);
}
const reply = {};
const isOwnApp = ({ app }) => app === "Chrome" || app.startsWith("Chrome.UserData.");
if (act === "wake" && windows.some(isOwnApp)) reply.windowless = true;
else if (act === "open" || act === "wake") {
	const hwnd = 1 + Math.max(0, ...windows.map((w) => w.hwnd));
	reply.wasRunning = countProcesses() > 0;
	reply.exit = REFUSED;
	reply.opened = REFUSED === null
		? { hwnd, title: act === "open" ? flag("-Url") : "New tab - Google Chrome", app: flag("-App") }
		: null;
	if (reply.opened && RESTORED.length > 0) {
		reply.opened = RESTORED[0];
		windows.push(...RESTORED);
	} else if (reply.opened) windows.push(reply.opened);
	if (OPENS_LATE) reply.opened = null;
	fs.writeFileSync(FILE, JSON.stringify(windows));
}
if (act === "close") {
	windows = windows.filter((w) => !hwnds.includes(String(w.hwnd)));
	fs.writeFileSync(FILE, JSON.stringify(windows));
}
console.log(JSON.stringify({ ...reply, processes: countProcesses(), windows }));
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
		readCalls: () =>
			fs
				.readFileSync(callsFile, "utf8")
				.trim()
				.split("\n")
				.map((line): unknown => JSON.parse(line))
				.filter(isStrings),
		groupsFile,
		readGroups: (): FakeGroup[] =>
			JSON.parse(fs.readFileSync(groupsFile, "utf8")).groups,
		writeGroups: (groups: FakeGroup[], { hasBar = true } = {}) =>
			fs.writeFileSync(groupsFile, JSON.stringify({ groups, hasBar })),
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
