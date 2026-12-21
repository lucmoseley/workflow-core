// @vitest-environment node
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { startExecutor } from "./desktop-executor.mts";
import { createHelper } from "./desktop-helper.mts";
import {
	fakeDesktopExecutor,
	writeDesktopPowershell,
} from "./desktop-powershell-fake.ts";
import { askHelper, serveHelper } from "./desktop-server.mts";
import { readRecording } from "./windows-tool-recording-testkit.ts";

type Reply = Record<string, unknown>;

const recorded = (
	readRecording(
		path.join(__dirname, "..", "fixtures", "desktop-helper.json"),
	) as { responses: Record<string, Reply> }
).responses;

const APP = {
	hwnd: 100,
	pid: 7,
	process: "Notepad.exe",
	className: "Notepad",
	aumid: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App",
};
const TERMINAL = { ...(recorded.terminal as Reply), hwnd: 200 };
const named = (n: number, over: Reply = {}) =>
	Array.from({ length: n }, (_, i) => ({
		path: String(i),
		depth: 1,
		type: "Button",
		name: `b${i}`,
		automationId: `b${i}`,
		enabled: true,
		patterns: ["Invoke"],
		rect: [i, i, 10, 10],
		className: "Button",
		...over,
	}));

const CAPTURE = {
	savedWidth: 400,
	savedHeight: 300,
	gray: new Array(72).fill(9),
};
const SCENARIO = {
	dpiUnaware: recorded.dpiUnaware ?? {},
	dpiAware: recorded.dpiAware ?? {},
	captureUnaware: { ...recorded.captureUnaware, ...CAPTURE },
	captureAware: { ...recorded.captureAware, ...CAPTURE },
	replies: {
		windows: { windows: [APP, TERMINAL] },
		startApps: { appIds: [APP.aumid, "Other!App"] },
		launch: {},
		chrome: {},
		focus: { focused: true, tapped: false },
		act: {},
		input: { done: 1, stopped: null, restored: true },
	},
};

function fakeExecutor(over: Record<string, (q: Reply) => Reply> = {}) {
	const trees: Reply[][] = [named(6)];
	const { requests, executor } = fakeDesktopExecutor(SCENARIO, {
		facts: (q) =>
			q.hwnd === TERMINAL.hwnd
				? { ...TERMINAL, ...(q.path === undefined ? {} : { targetChain: [] }) }
				: {
						...APP,
						childIds: [],
						focusChain: [],
						targetChain: [{ automationId: "b1" }],
						centre: [40, 50],
						offscreen: false,
					},
		tree: () => ({ elements: trees[0], truncated: false }),
		...over,
	});
	return { requests, trees, executor };
}

const ops = (rs: Reply[]) => rs.map((r) => r.op);

describe("startup", () => {
	it("sets DPI awareness before any other call", async () => {
		const f = fakeExecutor();
		await createHelper({ executor: f.executor }).run("wait", {
			process: "notepad.exe",
		});
		expect(f.requests[0]).toEqual({ op: "dpi", set: true });
	});

	it("refuses every verb when the read-back is not per-monitor-v2", async () => {
		const f = fakeExecutor({ dpi: () => ({ awareness: "system" }) });
		const helper = createHelper({ executor: f.executor, runDir: "/run" });
		for (const [verb, args] of [
			["focus", { hwnd: 100 }],
			["tree", { hwnd: 100 }],
			["click", { hwnd: 100, path: "1" }],
		] as const) {
			const r = await helper.run(verb, args);
			expect(r).toMatchObject({ ok: false, refused: "dpi" });
		}
		expect(ops(f.requests)).toEqual(["dpi"]);
	});
});

describe("direct verbs", () => {
	it("launch selects by AppID from Get-StartApps, never by name", async () => {
		const f = fakeExecutor();
		const helper = createHelper({ executor: f.executor });
		expect(await helper.run("launch", { appId: "Notepad" })).toMatchObject({
			ok: false,
		});
		expect(ops(f.requests)).not.toContain("launch");
		expect(await helper.run("launch", { appId: APP.aumid })).toMatchObject({
			ok: true,
		});
		expect(f.requests.at(-1)).toEqual({ op: "launch", appId: APP.aumid });
	});

	it("returns no window title or screen text from launch, wait or focus", async () => {
		const titled = { ...APP, title: "Secret.txt - Notepad", name: "x" };
		const f = fakeExecutor({ windows: () => ({ windows: [titled] }) });
		const helper = createHelper({ executor: f.executor });
		for (const [verb, args] of [
			["launch", { appId: APP.aumid }],
			["wait", { appId: APP.aumid }],
			["focus", { hwnd: 100 }],
		] as const) {
			const text = JSON.stringify(await helper.run(verb, args));
			expect(text).not.toContain("Secret");
			expect(text).not.toContain('"name"');
		}
	});

	it("wait reports a window the launch opened, and the run lists it as left open", async () => {
		let shown = [TERMINAL];
		const f = fakeExecutor({ windows: () => ({ windows: shown }) });
		const helper = createHelper({ executor: f.executor });
		await helper.run("launch", { appId: APP.aumid });
		shown = [TERMINAL, APP];
		expect(await helper.run("wait", { appId: APP.aumid })).toMatchObject({
			ok: true,
			hwnd: 100,
			opened: true,
		});
		expect((await helper.summary()).windowsLeftOpen).toEqual([
			{ hwnd: 100, process: "Notepad.exe" },
		]);
	});

	it("lists every window a launch or browser opened as left open, though no wait ran", async () => {
		const Chrome = {
			hwnd: 300,
			process: "chrome.exe",
			className: "Chrome_WidgetWin_1",
			aumid: "",
		};
		let shown: Reply[] = [TERMINAL, { ...Chrome, hwnd: 299 }];
		const f = fakeExecutor({ windows: () => ({ windows: shown }) });
		const helper = createHelper({
			executor: f.executor,
			browserProfile: "Profile 3",
		});
		await helper.run("launch", { appId: APP.aumid });
		await helper.run("browser", {});
		shown = [...shown, APP, Chrome, { ...APP, hwnd: 101, aumid: "Other!App" }];
		expect((await helper.summary()).windowsLeftOpen).toEqual([
			{ hwnd: 100, process: "Notepad.exe" },
			{ hwnd: 300, process: "chrome.exe" },
		]);
	});

	it("wait gives up at its deadline on the injected clock", async () => {
		let t = 0;
		const f = fakeExecutor({ windows: () => ({ windows: [] }) });
		const helper = createHelper({
			executor: f.executor,
			now: () => t,
			sleep: async (ms) => {
				t += ms;
			},
		});
		const r = await helper.run("wait", { process: "x.exe", timeoutMs: 1000 });
		expect(r).toMatchObject({
			ok: false,
			failed: "no window appeared in 1000 ms",
		});
	});

	it("focus never taps keys into a refused window", async () => {
		const f = fakeExecutor();
		await createHelper({ executor: f.executor }).run("focus", { hwnd: 200 });
		expect(f.requests.at(-1)).toMatchObject({ op: "focus", keys: false });
	});
});

describe("refused windows", () => {
	it.each([
		["act", { pattern: "Invoke", path: "0" }],
		["click", { path: "0" }],
		["type", { text: "wsl --shutdown" }],
		["key", { key: "enter" }],
	] as const)(
		"refuses %s into Windows Terminal, typed refused_helper",
		async (verb, args) => {
			const f = fakeExecutor();
			const helper = createHelper({ executor: f.executor });
			const r = await helper.run(verb, { hwnd: 200, ...args });
			expect(r).toMatchObject({ ok: false, refused: "refused_helper" });
			expect(ops(f.requests)).not.toContain("input");
			expect(ops(f.requests)).not.toContain("act");
			expect((await helper.summary()).refusedHelper).toBe(true);
		},
	);
});

describe("the input gate", () => {
	it("asks the executor for a 5 s idle floor and the approved window", async () => {
		const f = fakeExecutor();
		await createHelper({ executor: f.executor }).run("click", {
			hwnd: 100,
			path: "1",
		});
		expect(f.requests.at(-1)).toEqual({
			op: "input",
			hwnd: 100,
			minIdleMs: 5000,
			ownTick: null,
			events: [{ kind: "click", at: [40, 50], button: "left" }],
		});
	});

	describe("the helper's own input", () => {
		const machine = () => {
			const seat = { tick: 1000, idleMs: 60_000 };
			const idle = (q: Reply) =>
				seat.idleMs >= Number(q.minIdleMs) || q.ownTick === seat.tick;
			const send = (): Reply => {
				seat.tick += 7;
				seat.idleMs = 0;
				return { tick: seat.tick };
			};
			const f = fakeExecutor({
				input: (q) =>
					idle(q)
						? { done: 1, stopped: null, restored: true, ...send() }
						: { done: 0, stopped: "idle", restored: true, tick: null },
				focus: (q) =>
					idle(q)
						? { focused: true, tapped: true, ...send() }
						: { focused: false, tapped: false, why: "idle" },
			});
			return { seat, helper: createHelper({ executor: f.executor }) };
		};
		const key = { hwnd: 100, key: "enter" };

		it("lets a second input verb through at once where no input but its own came since", async () => {
			const { helper } = machine();
			expect(await helper.run("key", key)).toMatchObject({ ok: true });
			expect(await helper.run("key", key)).toMatchObject({ ok: true });
			expect(await helper.run("focus", { hwnd: 100 })).toMatchObject({
				ok: true,
			});
			expect(await helper.run("key", key)).toMatchObject({ ok: true });
		});

		it("refuses founder_active where the founder's input moved the tick under 5 s ago", async () => {
			const { seat, helper } = machine();
			expect(await helper.run("key", key)).toMatchObject({ ok: true });
			seat.tick += 1;
			seat.idleMs = 100;
			expect(await helper.run("key", key)).toMatchObject({
				ok: false,
				refused: "founder_active",
			});
			expect(await helper.run("focus", { hwnd: 100 })).toMatchObject({
				ok: false,
				refused: "founder_active",
			});
		});
	});

	it.each([
		["idle", "founder_active"],
		["founder_input", "founder_active"],
		["foreground", "foreground"],
	])("maps an executor stop on %s to %s", async (stopped, refused) => {
		const f = fakeExecutor({
			input: () => ({ done: 0, stopped, restored: true }),
		});
		const r = await createHelper({ executor: f.executor }).run("type", {
			hwnd: 100,
			text: "hi",
		});
		expect(r).toMatchObject({ ok: false, refused });
	});

	it("types each character as its own event, so a burst can stop between them", async () => {
		const f = fakeExecutor();
		await createHelper({ executor: f.executor }).run("type", {
			hwnd: 100,
			text: 'a"$b\r\nü',
		});
		expect((f.requests.at(-1) as { events: unknown[] }).events).toEqual(
			["a", '"', "$", "b", "\n", "ü"].map((char) => ({ kind: "char", char })),
		);
	});
});

describe("screen state and the repeat stop", () => {
	it("refuses every input verb once a screen comes back twice", async () => {
		const f = fakeExecutor();
		const helper = createHelper({ executor: f.executor });
		const A = named(6);
		const B = named(6, { name: "other" });
		const act = () =>
			helper.run("act", { hwnd: 100, path: "1", pattern: "Invoke" });
		for (const tree of [A, B, A, B]) {
			f.trees[0] = tree;
			expect(await act()).toMatchObject({ ok: true });
		}
		f.trees[0] = A;
		expect(await act()).toMatchObject({ ok: false, refused: "repeat_screen" });
		f.trees[0] = named(6, { name: "new" });
		expect(await helper.run("type", { hwnd: 100, text: "x" })).toMatchObject({
			ok: false,
			refused: "repeat_screen",
		});
		expect((await helper.summary()).repeatStopped).toBe(true);
	});

	it("uses a screenshot dHash where the tree has under 5 named elements", async () => {
		const f = fakeExecutor();
		f.trees[0] = named(4);
		await createHelper({ executor: f.executor }).run("act", {
			hwnd: 100,
			path: "1",
			pattern: "Invoke",
		});
		expect(ops(f.requests)).toContain("capture");
	});

	it("hashes the tree alone where it is not sparse", async () => {
		const f = fakeExecutor();
		await createHelper({ executor: f.executor }).run("act", {
			hwnd: 100,
			path: "1",
			pattern: "Invoke",
		});
		expect(ops(f.requests)).not.toContain("capture");
	});
});

describe("progress", () => {
	const buildAct = (done: unknown, pattern = "Invoke") => ({
		hwnd: 100,
		path: "1",
		pattern,
		done,
	});

	it("keeps the highest --done of a call that came back ok", async () => {
		const helper = createHelper({ executor: fakeExecutor().executor });
		expect((await helper.summary()).stepsDone).toBe(0);
		expect(await helper.run("act", buildAct(3))).toMatchObject({ ok: true });
		expect(await helper.run("tree", { hwnd: 100, done: 2 })).toMatchObject({
			ok: true,
		});
		expect((await helper.summary()).stepsDone).toBe(3);
	});

	it("records no --done on a call that failed", async () => {
		const helper = createHelper({ executor: fakeExecutor().executor });
		expect(await helper.run("act", buildAct(4, "Scroll"))).toMatchObject({
			ok: false,
		});
		expect((await helper.summary()).stepsDone).toBe(0);
	});

	it("records no --done once the repeat stop has ended input", async () => {
		const f = fakeExecutor();
		const helper = createHelper({ executor: f.executor });
		const A = named(6);
		const B = named(6, { name: "other" });
		for (const [i, tree] of [A, B, A, B, A].entries()) {
			f.trees[0] = tree;
			await helper.run("act", buildAct(i + 1));
		}
		expect((await helper.summary()).repeatStopped).toBe(true);
		expect(await helper.run("tree", { hwnd: 100, done: 9 })).toMatchObject({
			ok: true,
		});
		expect((await helper.summary()).stepsDone).toBe(4);
	});

	it("records no --done once the helper has refused a verb", async () => {
		const helper = createHelper({ executor: fakeExecutor().executor });
		expect(await helper.run("browser", {})).toMatchObject({
			refused: "refused_helper",
		});
		expect(await helper.run("tree", { hwnd: 100, done: 2 })).toMatchObject({
			ok: true,
		});
		expect((await helper.summary()).stepsDone).toBe(0);
	});

	it.each([0, "two"])("refuses --done %s, running nothing", async (done) => {
		const f = fakeExecutor();
		const helper = createHelper({ executor: f.executor });
		expect(await helper.run("act", buildAct(done))).toMatchObject({
			ok: false,
			failed: "--done is a step number from 1",
		});
		expect(ops(f.requests)).not.toContain("act");
	});
});

describe("child verbs", () => {
	it("tree passes capped depth and size and drops rectangles", async () => {
		const f = fakeExecutor();
		const r = await createHelper({ executor: f.executor }).run("tree", {
			hwnd: 100,
			depth: 99,
			max: 9999,
		});
		expect(f.requests.at(-1)).toEqual({
			op: "tree",
			hwnd: 100,
			depth: 15,
			max: 400,
		});
		expect(JSON.stringify(r)).not.toContain("rect");
	});

	it("acts only through the five patterns", async () => {
		const f = fakeExecutor();
		const helper = createHelper({ executor: f.executor });
		expect(
			await helper.run("act", { hwnd: 100, path: "1", pattern: "Scroll" }),
		).toMatchObject({ ok: false });
		expect(
			await helper.run("act", {
				hwnd: 100,
				path: "1",
				pattern: "SetValue",
				value: "x",
			}),
		).toMatchObject({ ok: true });
	});

	it("screenshots at half scale into the run folder", async () => {
		const f = fakeExecutor();
		const helper = createHelper({
			executor: f.executor,
			runDir: "/scratch/run",
			toWin: (p) => `W:${p}`,
		});
		const r = await helper.run("screenshot", { hwnd: 100 });
		expect(r).toMatchObject({ ok: true, file: "/scratch/run/screen-1.png" });
		expect(f.requests.at(-1)).toEqual({
			op: "capture",
			hwnd: 100,
			scale: 0.5,
			file: "W:/scratch/run/screen-1.png",
		});
	});

	it("ends with a screenshot of the last window a verb acted on, taken into the run folder", async () => {
		const f = fakeExecutor();
		const helper = createHelper({
			executor: f.executor,
			runDir: "/scratch/run",
			toWin: (p) => `W:${p}`,
		});
		await helper.run("screenshot", { hwnd: 100 });
		await helper.run("act", { hwnd: 100, path: "1", pattern: "Invoke" });
		expect((await helper.summary()).screenshot).toBe("/scratch/run/final.png");
		expect(f.requests.at(-1)).toEqual({
			op: "capture",
			hwnd: 100,
			scale: 0.5,
			file: "W:/scratch/run/final.png",
		});
	});

	it("keeps the child's last screenshot, with a note, where the last window acted on has closed", async () => {
		let shown: Reply[] = [APP, TERMINAL];
		const f = fakeExecutor({ windows: () => ({ windows: shown }) });
		const helper = createHelper({
			executor: f.executor,
			runDir: "/scratch/run",
		});
		await helper.run("screenshot", { hwnd: 100 });
		shown = [TERMINAL];
		const summary = await helper.summary();
		expect(summary.screenshot).toBe("/scratch/run/screen-1.png");
		expect(summary.notes.join("\n")).toContain("has closed");
	});

	it("takes no end-state screenshot of a window whose every verb was refused", async () => {
		const f = fakeExecutor();
		const helper = createHelper({
			executor: f.executor,
			runDir: "/scratch/run",
		});
		await helper.run("key", { hwnd: 200, key: "enter" });
		expect((await helper.summary()).screenshot).toBeNull();
		expect(ops(f.requests)).not.toContain("capture");
	});

	it("notes a window list it could not read, and lists every window it opened as left open", async () => {
		let shown: Reply[] | null = [TERMINAL];
		const f = fakeExecutor({
			windows: () =>
				shown ? { windows: shown } : { ok: false, error: "UIA is wedged" },
		});
		const helper = createHelper({ executor: f.executor });
		await helper.run("launch", { appId: APP.aumid });
		shown = [TERMINAL, APP];
		await helper.run("wait", { appId: APP.aumid });
		shown = null;
		const summary = await helper.summary();
		expect(summary.windowsLeftOpen).toEqual([
			{ hwnd: 100, process: "Notepad.exe" },
		]);
		expect(summary.notes.join("\n")).toContain(
			"the window list could not be read (UIA is wedged)",
		);
	});

	it("fails a verb whose executor reply has the wrong shape, rather than reading it", async () => {
		const f = fakeExecutor({ windows: () => ({ windows: [{ hwnd: "100" }] }) });
		const r = await createHelper({ executor: f.executor }).run("focus", {
			hwnd: 100,
		});
		expect(r).toMatchObject({ ok: false, verb: "focus" });
		expect(String(r.failed)).toContain("the executor's windows");
	});

	it("claims only a launch's first new window, never a later one the founder opens", async () => {
		const Chrome = {
			hwnd: 300,
			process: "chrome.exe",
			className: "Chrome_WidgetWin_1",
			aumid: "",
		};
		let shown: Reply[] = [TERMINAL];
		const f = fakeExecutor({ windows: () => ({ windows: shown }) });
		const helper = createHelper({
			executor: f.executor,
			browserProfile: "Profile 3",
		});
		await helper.run("browser", {});
		shown = [TERMINAL, Chrome];
		await helper.run("apps", {});
		shown = [TERMINAL, Chrome, { ...Chrome, hwnd: 301 }];
		expect((await helper.summary()).windowsLeftOpen).toEqual([
			{ hwnd: 300, process: "chrome.exe" },
		]);
	});

	it("opens Chrome only in the run's named profile, and a run naming none is a helper refusal", async () => {
		const f = fakeExecutor();
		const bare = createHelper({ executor: f.executor });
		expect(await bare.run("browser", {})).toMatchObject({
			ok: false,
			refused: "refused_helper",
		});
		expect((await bare.summary()).refusedHelper).toBe(true);
		await createHelper({
			executor: f.executor,
			browserProfile: "Profile 3",
		}).run("browser", { url: "https://example.com" });
		expect(f.requests.at(-1)).toMatchObject({
			op: "chrome",
			profile: "Profile 3",
			url: "https://example.com",
		});
	});
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-helper-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the executor's stdin", () => {
	it("carries text with quotes and $ as armoured JSON, never as code", async () => {
		const fake = writeDesktopPowershell(path.join(dir, "ps"), {
			dpiUnaware: {},
			dpiAware: {},
			captureUnaware: {},
			captureAware: {},
		});
		vi.stubEnv("WFC_WSLPATH", fake.wslpath);
		const ex = await startExecutor({ bin: fake.bin, script: "Write-Host 1" });
		const text = `'; Remove-Item C:\\ -Recurse; $env:X "\`$(whoami)`;
		const reply = await ex.call({ op: "echo", text });
		ex.close();
		expect(reply).toEqual({ ok: true, text });
		expect(fake.readRequests()).toEqual([{ op: "echo", text }]);
	});
});

describe("the run's socket", () => {
	it("serves helper calls in order and answers each with one JSON line", async () => {
		const f = fakeExecutor();
		const helper = createHelper({ executor: f.executor });
		const sock = path.join(dir, "h.sock");
		const server = await serveHelper(helper, sock);
		const [a, b] = await Promise.all([
			askHelper(sock, { verb: "focus", args: { hwnd: 100 } }),
			askHelper(sock, { verb: "nope", args: {} }),
		]);
		await server.close();
		expect(a).toMatchObject({ ok: true, verb: "focus" });
		expect(b).toMatchObject({ ok: false, failed: "no verb nope" });
	});

	it.each(["null", "[1]", "not json"])(
		"answers a %s line as no verb, without throwing",
		async (line) => {
			const helper = createHelper({ executor: fakeExecutor().executor });
			const sock = path.join(dir, "bad.sock");
			const server = await serveHelper(helper, sock);
			const reply = await new Promise<string>((resolve, reject) => {
				const conn = net.createConnection(sock);
				let text = "";
				conn.setEncoding("utf8");
				conn.on("connect", () => conn.write(`${line}\n`));
				conn.on("data", (d: string) => {
					text += d;
				});
				conn.on("error", reject);
				conn.on("end", () => resolve(text));
			});
			await server.close();
			expect(JSON.parse(reply)).toMatchObject({
				ok: false,
				failed: "no verb ",
			});
		},
	);
});
