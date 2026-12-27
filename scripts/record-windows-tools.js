#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { caught } = require("./lib/caught.js");
const { CHILD_TIMEOUT_MS, spawnRaw } = require("./lib/child-spawn.js");
const { readSize } = require("./lib/file-size.js");
const scan = require("./lib/pfn-scan.js");
const { diagDir, fetchSymbols, spawnCdb } = require("./lib/pfn-scan-host.js");
const { callExecutor, startExecutor } = require("./lib/desktop-executor.mts");
const { inDesktopSession } = require("./lib/desktop-session.mts");
const { pollUntil } = require("./lib/desktop-helper.mts");
const {
	ADDRESS_BOX_ID,
	RUN_BOX_ID,
	STATE_CAPS,
} = require("./lib/desktop-rules.mts");
const { asObject, objectsIn } = require("./lib/json-shape.mts");
const { runGroups } = require("./lib/chrome-groups.mts");
const { powershellBin, toWin } = require("./lib/windows-host.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE =
	"usage: record-windows-tools.js cdb [<dump>]|powershell|wslpath|desktop-helper|chrome-groups <hwnd>:<id>|chrome-saved-groups <hwnd>:<id> (a Claude tab group of your own, open or saved, which it deletes)";
// guess, workflow-core#5813: a few entries show a whole write and keep the fixture short
const READ_ENTRIES = 4;

/** @param {string} s */
const withoutUserNames = (s) =>
	s
		.replace(/([Cc]:\\Users\\)[^\\\s"']+/g, "$1user")
		.replace(/(\\\\wsl\.localhost\\[^\\]+\\home\\)[^\\\s"']+/g, "$1user")
		.replace(/record-\d+/g, "record");

/**
 * @param {string} file
 * @param {string[]} argv
 * @param {{cwd?: string}} [opts]
 */
function call(file, argv, opts = {}) {
	const r = spawnRaw(file, argv, { cwd: opts.cwd, timeout: CHILD_TIMEOUT_MS });
	if (r.error) throw new Error(`${file}: ${r.error.message}`);
	return {
		argv,
		status: r.status,
		stdout: withoutUserNames(r.stdout),
		stderr: withoutUserNames(r.stderr),
	};
}

function readNewestDump() {
	const dir = path.join(diagDir(), "dumps");
	const dumps = fs
		.readdirSync(dir)
		.filter((n) => n.endsWith(".dmp"))
		.map((n) => path.join(dir, n))
		.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
	if (!dumps[0]) throw new Error(`no .dmp in ${dir} to record cdb against`);
	return dumps[0];
}

/** @param {string} [given] */
function recordCdb(given) {
	const dump = given ?? readNewestDump();
	const work = path.join(diagDir(), `record-${process.pid}`);
	fs.mkdirSync(work, { recursive: true });
	/** @param {string} d @param {string} sym @param {string[]} commands */
	const cdb = (d, sym, commands) => {
		const r = spawnCdb(d, sym, commands, work);
		return {
			commands: commands.map(withoutUserNames),
			status: r.status,
			stdout: withoutUserNames(r.stdout),
			stderr: withoutUserNames(r.stderr),
		};
	};
	/** @param {string} sym @param {bigint} address @param {number} bytes */
	const writemem = (sym, address, bytes) => {
		const file = path.join(work, `${address.toString(16)}.bin`);
		const r = cdb(dump, sym, [
			`.writemem ${toWin(file)} 0x${address.toString(16)} L?0x${bytes.toString(16)}`,
			"q",
		]);
		return { ...r, asked: bytes, written: readSize(file) };
	};
	try {
		const symbols = path.join(diagDir(), "sym");
		const identity = cdb(dump, symbols, scan.IDENTITY_COMMANDS);
		const id = scan.parseIdentity(identity.stdout);
		if ("why" in id) throw new Error(id.why);
		const symbolDir = fetchSymbols(id);
		const layoutAnswer = cdb(dump, symbolDir, scan.LAYOUT_COMMANDS);
		const layout = scan.parseLayout(layoutAnswer.stdout);
		if ("why" in layout) throw new Error(layout.why);
		const first = scan.chunks(layout)[0];
		if (!first) throw new Error("the layout names no PFN run");
		return {
			identity,
			layout: layoutAnswer,
			read: writemem(symbolDir, first.address, READ_ENTRIES * layout.entrySize),
			unread: writemem(symbolDir, BigInt(0), layout.entrySize),
			unopened: cdb(
				path.join(diagDir(), "dumps", "absent.dmp"),
				symbols,
				scan.IDENTITY_COMMANDS,
			),
		};
	} finally {
		fs.rmSync(work, { recursive: true, force: true });
	}
}

function recordPowershell() {
	const ps = powershellBin();
	const cwd = diagDir();
	if (!fs.existsSync(cwd))
		throw new Error(`${cwd} is absent: powershell.exe runs from it`);
	const ps1 = path.join(cwd, "live-dump.ps1");
	if (!fs.existsSync(ps1))
		throw new Error(`${ps1} is absent: run scripts/install-pfn-watch.sh`);
	return {
		command: call(
			ps,
			["-NoProfile", "-Command", "& 'cmd.exe' /c 'echo @@probe'"],
			{ cwd },
		),
		failing: call(ps, ["-NoProfile", "-Command", "& 'cmd.exe' /c 'exit 3'"], {
			cwd,
		}),
		check: call(
			ps,
			[
				"-NoProfile",
				"-ExecutionPolicy",
				"Bypass",
				"-File",
				toWin(ps1),
				"-Check",
			],
			{ cwd },
		),
	};
}

function recordWslpath() {
	const toWindows = call("wslpath", ["-w", "/mnt/c/diag/5743/dumps/live.dmp"]);
	return {
		roundTrip: [toWindows, call("wslpath", ["-u", toWindows.stdout.trim()])],
	};
}

// guess: ten seconds for a dialog to open, workflow-core#6308
const NEW_WINDOW_WAIT_MS = 10_000;
// guess: Explorer fills its address bar and search box within 1.5 s of showing, workflow-core#6308
const EXPLORER_SETTLE_MS = 1500;

/**
 * @typedef {import("./lib/desktop-executor.mts").ExecReply} Reply
 * @typedef {import("./lib/desktop-executor.mts").Window} Win
 * @typedef {import("./lib/desktop-executor.mts").Element} Element
 */

/**
 * @param {import("./lib/desktop-executor.mts").Executor} ex
 * @param {Record<string, unknown>} request
 */
const ask = (ex, request) =>
	callExecutor(ex, request).catch((e) => {
		throw new Error(`${request.op}: ${caught(e).message}`);
	});

/** @param {Reply} capture */
const sizeOf = ({ width, height }) => ({ width, height });

/**
 * @param {import("./lib/desktop-executor.mts").Executor} ex
 * @param {(w: Win) => boolean} match
 * @param {Set<number>} before
 */
async function readNewWindow(ex, match, before) {
	const hit = await pollUntil(
		async () =>
			((await ask(ex, { op: "windows" })).windows ?? []).find(
				(w) => !before.has(w.hwnd) && match(w),
			) ?? null,
		NEW_WINDOW_WAIT_MS,
	);
	if (!hit) throw new Error("the window this recorder opened did not appear");
	return hit;
}

/**
 * @param {import("./lib/desktop-executor.mts").Executor} ex
 * @param {number} hwnd
 * @param {string} automationId
 */
async function readFactsAt(ex, hwnd, automationId) {
	const { elements = [] } = await ask(ex, {
		op: "tree",
		hwnd,
		...STATE_CAPS,
	});
	const el = elements.find(
		(/** @type {Element} */ e) => e.automationId === automationId,
	);
	if (!el) throw new Error(`no element ${automationId} in window ${hwnd}`);
	return ask(ex, { op: "facts", hwnd, path: el.path });
}

/** @param {string[]} argv */
function runOnDesktop(argv) {
	const launch = inDesktopSession(argv);
	spawnSync(launch.bin, launch.args, { stdio: "ignore" });
}

async function recordDesktopHelper() {
	const ex = await startExecutor();
	/** @type {number[]} */
	const mine = [];
	try {
		const unaware = sizeOf(await ask(ex, { op: "capture", hwnd: "desktop" }));
		const dpiUnaware = await ask(ex, { op: "dpi" });
		const dpiAware = await ask(ex, { op: "dpi", set: true });
		const aware = sizeOf(await ask(ex, { op: "capture", hwnd: "desktop" }));
		const dpiAfterSet = await ask(ex, { op: "dpi" });
		const all = (await ask(ex, { op: "windows" })).windows ?? [];
		const term = all.find(
			(/** @type {Win} */ w) => w.process === "WindowsTerminal.exe",
		);
		if (!term) throw new Error("no Windows Terminal window to record");
		const before = new Set(
			all.map((/** @type {{hwnd: number}} */ w) => w.hwnd),
		);
		runOnDesktop([
			"powershell.exe",
			"-NoProfile",
			"-Command",
			"(New-Object -ComObject Shell.Application).FileRun()",
		]);
		const run = await readNewWindow(
			ex,
			(w) => w.className === "#32770",
			before,
		);
		mine.push(run.hwnd);
		runOnDesktop(["explorer.exe", "C:\\Windows"]);
		const explorer = await readNewWindow(
			ex,
			(w) => w.className === "CabinetWClass",
			before,
		);
		mine.push(explorer.hwnd);
		await new Promise((r) => setTimeout(r, EXPLORER_SETTLE_MS));
		return {
			dpiUnaware,
			dpiAware,
			dpiAfterSet,
			captureUnaware: unaware,
			captureAware: aware,
			terminal: await ask(ex, { op: "facts", hwnd: term.hwnd }),
			runDialog: await readFactsAt(ex, run.hwnd, RUN_BOX_ID),
			explorerAddressBar: await readFactsAt(ex, explorer.hwnd, ADDRESS_BOX_ID),
			explorerSearchBox: await readFactsAt(
				ex,
				explorer.hwnd,
				"FileExplorerSearchBox",
			),
		};
	} finally {
		for (const hwnd of mine) await ex.call({ op: "close", hwnd });
		ex.close();
	}
}

/** @param {string} [target] */
function recordChromeGroups(target = "") {
	const [hwnd = "", id] = target.split(":");
	if (!id) throw new Error("name the group to delete as <hwnd>:<id>");
	const read = asObject(JSON.parse(runGroups(["read", hwnd])));
	const groups = objectsIn(read?.groups).filter((g) => g.id === id);
	if (groups.length !== 1)
		throw new Error(`window ${hwnd} shows no Claude tab group ${id}`);
	return {
		read: { ...read, groups },
		delete: asObject(JSON.parse(runGroups(["delete", target]))),
	};
}

/** @type {Record<string, (arg?: string) => object | Promise<object>>} */
const RECORDERS = {
	cdb: recordCdb,
	powershell: recordPowershell,
	wslpath: recordWslpath,
	"desktop-helper": recordDesktopHelper,
	"chrome-groups": recordChromeGroups,
	"chrome-saved-groups": recordChromeGroups,
};

async function main() {
	/** @type {string[]} */
	let positionals;
	/** @type {{help?: boolean}} */
	let values;
	try {
		({ positionals, values } = parseArgs({
			options: { help: { type: "boolean" } },
			allowPositionals: true,
		}));
	} catch {
		positionals = [];
		values = {};
	}
	if (values.help) {
		writeFd(1, `${USAGE}\n`);
		return 0;
	}
	const tool = positionals[0] ?? "";
	const record = RECORDERS[tool];
	const takesArg = tool === "cdb" || record === recordChromeGroups;
	if (!record || positionals.length > (takesArg ? 2 : 1)) {
		writeFd(2, `${USAGE}\n`);
		return 2;
	}
	const fixture = path.join(__dirname, "fixtures", `${tool}.json`);
	const recorded = {
		recordedBy: `node scripts/record-windows-tools.js ${tool}`,
		responses: await record(positionals[1]),
	};
	fs.writeFileSync(fixture, `${JSON.stringify(recorded, null, "\t")}\n`);
	writeFd(1, `recorded ${fixture}\n`);
	return 0;
}

main().then(
	(code) => {
		process.exitCode = code;
	},
	(e) => {
		writeFd(2, `${caught(e).message}\n`);
		process.exitCode = 1;
	},
);
