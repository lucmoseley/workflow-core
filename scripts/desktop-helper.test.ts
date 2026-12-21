// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeDesktopPowershell } from "./lib/desktop-powershell-fake.ts";
import { serveHelper } from "./lib/desktop-server.mts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "desktop-helper.mts");
const SCENARIO = {
	dpiUnaware: { awareness: "unaware" },
	dpiAware: { awareness: "per-monitor-v2" },
	captureUnaware: {},
	captureAware: {},
	replies: {
		startApps: { appIds: ["Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"] },
	},
};
let dir = "";
let fake: ReturnType<typeof writeDesktopPowershell>;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-helper-program-"));
	fake = writeDesktopPowershell(path.join(dir, "ps"), SCENARIO);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function helper(args: string[], env: Record<string, string> = {}) {
	const { WFC_DESKTOP_SOCKET: _, ...inherited } = process.env;
	return new Promise<{ status: number | null; reply: Record<string, unknown> }>(
		(resolve, reject) => {
			const child = keptSpawn("boundary").spawn(
				process.execPath,
				[SCRIPT, ...args],
				{
					env: {
						...inherited,
						WFC_POWERSHELL: fake.bin,
						WFC_WSLPATH: fake.wslpath,
						...env,
					},
				},
			);
			let out = "";
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (d: string) => {
				out += d;
			});
			child.on("error", reject);
			child.on("close", (status) =>
				resolve({ status, reply: JSON.parse(out.trim()) }),
			);
		},
	);
}

describe("desktop-helper.mts", () => {
	it("prints the verb's reply and exits 0 where it succeeds", async () => {
		const r = await helper(["apps", "--match", "notepad"]);
		expect(r).toEqual({
			status: 0,
			reply: {
				ok: true,
				verb: "apps",
				appIds: ["Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"],
			},
		});
	});

	it("exits 1 where the verb fails", async () => {
		const r = await helper(["launch", "--app-id", "Nope"]);
		expect(r).toEqual({
			status: 1,
			reply: {
				ok: false,
				verb: "launch",
				failed:
					"no Start entry has the AppID 'Nope'; list them with the apps verb",
			},
		});
	});

	it("exits 2 on a child verb outside the desktop child, starting no executor", async () => {
		const before = fake.readRequests().length;
		const r = await helper(["tree", "--hwnd", "1"]);
		expect(r.status).toBe(2);
		expect(String(r.reply.failed)).toContain(
			"runs only inside the desktop child",
		);
		expect(fake.readRequests()).toHaveLength(before);
	});

	it("sends the verb to the run's socket where WFC_DESKTOP_SOCKET names one", async () => {
		const socket = path.join(dir, "run.sock");
		const server = await serveHelper(
			{ run: async (verb, args) => ({ ok: true, verb, args }) },
			socket,
		);
		try {
			const r = await helper(["click", "--hwnd", "100", "--path", "0.1"], {
				WFC_DESKTOP_SOCKET: socket,
			});
			expect(r).toEqual({
				status: 0,
				reply: { ok: true, verb: "click", args: { hwnd: 100, path: "0.1" } },
			});
		} finally {
			await server.close();
		}
	});

	it("sends act a --value-file's text as its value, less one trailing newline", async () => {
		const socket = path.join(dir, "run.sock");
		const file = path.join(dir, "message.txt");
		fs.writeFileSync(file, 'say `hi` to $HOME\'s "world"\n');
		const server = await serveHelper(
			{ run: async (verb, args) => ({ ok: true, verb, args }) },
			socket,
		);
		try {
			const r = await helper(
				[
					"act",
					...["--hwnd", "100", "--path", "0.1", "--pattern", "SetValue"],
					...["--value-file", file],
				],
				{ WFC_DESKTOP_SOCKET: socket },
			);
			expect(r).toEqual({
				status: 0,
				reply: {
					ok: true,
					verb: "act",
					args: {
						hwnd: 100,
						path: "0.1",
						pattern: "SetValue",
						value: 'say `hi` to $HOME\'s "world"',
					},
				},
			});
		} finally {
			await server.close();
		}
	});

	it.each([
		{
			name: "a missing file, exiting 1",
			flags: () => ["--value-file", path.join(dir, "absent.txt")],
			status: 1,
			failed: "absent.txt could not be read (no such file)",
		},
		{
			name: "a file it cannot read, exiting 1 with the reason",
			flags: () => ["--value-file", dir],
			status: 1,
			failed: "could not be read (EISDIR",
		},
		{
			name: "--value with --value-file, exiting 2",
			flags: () => ["--value", "x", "--value-file", dir],
			status: 2,
			failed: "give --value or --value-file, not both",
		},
	])("refuses $name, sending nothing", async ({ flags, status, failed }) => {
		const socket = path.join(dir, "run.sock");
		const sent: string[] = [];
		const server = await serveHelper(
			{
				run: async (verb) => {
					sent.push(verb);
					return { ok: true, verb };
				},
			},
			socket,
		);
		try {
			const r = await helper(
				[
					"act",
					...["--hwnd", "100", "--path", "0.1", "--pattern", "SetValue"],
					...flags(),
				],
				{ WFC_DESKTOP_SOCKET: socket },
			);
			expect(r.status).toBe(status);
			expect(r.reply).toMatchObject({ ok: false, verb: "act" });
			expect(String(r.reply.failed)).toContain(failed);
			expect(sent).toEqual([]);
		} finally {
			await server.close();
		}
	});

	it("prints a failed reply and exits 1 where the executor cannot start", async () => {
		const r = await helper(["apps"], {
			WFC_POWERSHELL: path.join(dir, "absent-powershell"),
		});
		expect(r.status).toBe(1);
		expect(String(r.reply.failed)).toContain(
			"the desktop helper could not start",
		);
	});
});
