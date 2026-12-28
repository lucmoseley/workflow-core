// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFakeDesktop } from "./lib/chrome-windows-fake.ts";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { isGroupDead, killGroup } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

const ACCOUNT = "work@example.test";
const CODE = `${"a".repeat(24)}#${"b".repeat(24)}`;
const LINK = "https://claude.ai/oauth/authorize?z-opaque";
const FOUNDERS = { hwnd: 3, title: "Inbox - Google Chrome", app: "Chrome" };
const SID = "00000000-0000-4000-8000-000000008524";

let dir = "";
let desktop: ReturnType<typeof buildFakeDesktop>;
const groups: number[] = [];

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-sign-in-"));
	desktop = buildFakeDesktop(dir);
	desktop.write([FOUNDERS]);
});

afterEach(async () => {
	for (const pgid of groups.splice(0)) {
		killGroup(pgid);
		await waitUntil("the sign-in's processes to die", () => isGroupDead(pgid));
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

const seenFile = () => path.join(dir, "windows-at-code.json");
const accountFile = () => path.join(dir, "account");

const writeClaude = () =>
	writeFakeBin(
		path.join(dir, "bin"),
		"claude",
		`account=${shellQuote(accountFile())}
if [[ "$2" == status ]]; then
	[[ -f "$account" ]] || { echo '{"loggedIn": false}'; exit 1; }
	echo "{\\"loggedIn\\": true, \\"email\\": \\"$(<"$account")\\"}"
	exit 0
fi
echo "visit: ${LINK}"
read -r code || exit 1
[[ "$code" == ${shellQuote(CODE)} ]] || exit 1
printf %s "$5" >"$account"`,
	);

function writePowershell(copied: string) {
	const chrome = desktop.writePowershell();
	return writeFakeBin(
		path.join(dir, "bin"),
		"powershell-and-clipboard",
		`case "$(base64 -d <<<"\${@: -1}")" in
*copied-code.ps1*) echo READY
	until grep -q oauth ${shellQuote(desktop.file)}; do sleep 0.02; done
	cp ${shellQuote(desktop.file)} ${shellQuote(seenFile())}
	${copied} ;;
*) exec ${shellQuote(chrome)} "$@" ;;
esac`,
	);
}

const buildLoginArgs = (account: string) => ["--account", account];

function start(copied: string, args = buildLoginArgs(ACCOUNT)) {
	const child = keptSpawn("signal").spawn(
		process.execPath,
		[
			path.join(__dirname, "claude-sign-in.mts"),
			"--config-dir",
			path.join(dir, "seat"),
			...args,
		],
		{
			detached: true,
			env: {
				...process.env,
				CLAUDE_CODE_SESSION_ID: SID,
				CLAUDE_CONFIG_DIR: path.join(dir, "own"),
				...desktop.buildEnv({ "Profile 2": { user_name: ACCOUNT } }),
				WFC_CLAUDE_BIN: writeClaude(),
				WFC_POWERSHELL: writePowershell(copied),
			},
		},
	);
	if (child.pid) groups.push(child.pid);
	let out = "";
	const opened = new Promise<void>((resolve) => {
		const read = (chunk: Buffer) => {
			out += chunk;
			if (out.includes("page open")) resolve();
		};
		child.stdout.on("data", read);
		child.stderr.on("data", read);
	});
	const ended = new Promise<{ status: number | null; out: string }>((resolve) =>
		child.on("close", (status) => resolve({ status, out })),
	);
	return { child, opened, ended };
}

describe("#8524: a config folder is signed in through one page, closed after", () => {
	it("hands the copied code to the login, prints neither it nor the link, and closes the page", async () => {
		const { status, out } = await start(`echo "CODE ${CODE}"`).ended;
		expect(out).toContain("is signed in\n");
		expect(status).toBe(0);
		expect(out).not.toContain(CODE);
		expect(out).not.toContain(LINK);
		expect(JSON.parse(fs.readFileSync(seenFile(), "utf8"))).toEqual([
			FOUNDERS,
			{ hwnd: 4, title: LINK, app: "Chrome.UserData.Profile2" },
		]);
		expect(desktop.read()).toEqual([FOUNDERS]);
	});

	it.each([
		["no code is copied in the wait", "true", "no code was copied"],
		[
			"the login refuses the code",
			'echo "CODE wrong#wrong"',
			"the login did not take the copied code",
		],
	])("closes the page and exits 1 where %s", async (_, copied, why) => {
		const { status, out } = await start(copied).ended;
		expect(out).toContain(`is not signed in: ${why}`);
		expect(status).toBe(1);
		expect(desktop.read()).toEqual([FOUNDERS]);
	});

	it("closes the page where it is stopped while it waits", async () => {
		const run = start("exec sleep 30");
		await run.opened;
		run.child.kill("SIGTERM");
		const { status, out } = await run.ended;
		expect(out).toContain("stopped before the sign-in finished");
		expect(status).toBe(1);
		expect(desktop.read()).toEqual([FOUNDERS]);
	});

	it("leaves its page on the session's record where it is killed", async () => {
		const run = start("exec sleep 30");
		await run.opened;
		run.child.kill("SIGKILL");
		await run.ended;
		const marker = path.join(dir, `.claude/tmp/markers/.chrome-windows-${SID}`);
		expect(JSON.parse(fs.readFileSync(marker, "utf8")).opened).toEqual([
			{ hwnd: 4, title: LINK, profile: "Profile 2" },
		]);
	});

	it.each([
		[
			"does nothing for a folder already signed in to it",
			ACCOUNT,
			0,
			"is already signed in\n",
		],
		[
			"refuses one signed in to another account",
			"other@example.test",
			1,
			"is signed in to another account; sign it out first",
		],
	])("%s", async (_, holder, want, why) => {
		fs.writeFileSync(accountFile(), holder);
		const { status, out } = await start("true").ended;
		expect(out).toContain(why);
		expect(status).toBe(want);
		expect(fs.existsSync(seenFile())).toBe(false);
		expect(fs.readFileSync(accountFile(), "utf8")).toBe(holder);
	});

	it.each([
		["signed in", ACCOUNT, "met: "],
		["signed out", null, "unmet: "],
	])(
		"--check says a folder is %s, opening nothing",
		async (state, holder, verdict) => {
			fs.mkdirSync(path.join(dir, "seat"));
			if (holder) fs.writeFileSync(accountFile(), holder);
			const { status, out } = await start("true", ["--check"]).ended;
			expect(out).toBe(`${verdict}${path.join(dir, "seat")} is ${state}\n`);
			expect(status).toBe(0);
			expect(desktop.read()).toEqual([FOUNDERS]);
		},
	);

	it.each([
		["neither", []],
		["both", ["--check", ...buildLoginArgs(ACCOUNT)]],
	])("refuses a call with %s of --account and --check", async (_, args) => {
		const { status, out } = await start("true", args).ended;
		expect(out).toContain("with one of --account and --check");
		expect(status).toBe(2);
	});

	it("--check prints unmet where the folder's login cannot be read", async () => {
		fs.mkdirSync(path.join(dir, "seat"));
		fs.writeFileSync(accountFile(), '"');
		const { status, out } = await start("true", ["--check"]).ended;
		expect(out).toMatch(/^unmet: .* could not be read: .*printed no JSON/);
		expect(status).toBe(0);
	});

	it("--check names a folder that does not exist", async () => {
		const { out } = await start("true", ["--check"]).ended;
		expect(out).toBe(`unmet: ${path.join(dir, "seat")} does not exist\n`);
	});

	it("opens nothing for an account no Chrome profile is signed in to", async () => {
		const { status, out } = await start(
			"true",
			buildLoginArgs("nobody@example.test"),
		).ended;
		expect(out).toContain("0 Chrome profiles are signed in to");
		expect(status).toBe(1);
		expect(desktop.read()).toEqual([FOUNDERS]);
	});
});
