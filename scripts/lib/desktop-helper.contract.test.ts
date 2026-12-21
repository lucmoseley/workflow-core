// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	callExecutor,
	type Executor,
	startExecutor,
} from "./desktop-executor.mts";
import {
	type DesktopScenario,
	fakeDesktopExecutor,
	writeDesktopPowershell,
} from "./desktop-powershell-fake.ts";
import {
	ADDRESS_BOX_ID,
	RUN_BOX_ID,
	refusal,
	STATE_CAPS,
} from "./desktop-rules.mts";
import {
	itNamesItsRecorder,
	type Recording,
	readRecording,
} from "./windows-tool-recording-testkit.ts";

type Reply = Record<string, unknown>;
interface Answers {
	dpi: { unaware: Reply; aware: Reply; afterSet: Reply };
	capture: { unaware: Reply; aware: Reply };
	facts: Reply;
	refused: { terminal?: Reply; runDialog?: Reply; addressBar?: Reply };
}

const recorded = readRecording(
	path.join(__dirname, "..", "fixtures", "desktop-helper.json"),
) as Recording<Record<string, Reply>>;

const REAL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

const CASES: { name: string; check: (a: Answers) => void }[] = [
	{
		name: "setting per-monitor-v2 DPI awareness reads back as per-monitor-v2",
		check({ dpi }) {
			expect(dpi.unaware.awareness).not.toBe("per-monitor-v2");
			expect(dpi.aware.awareness).toBe("per-monitor-v2");
		},
	},
	{
		name: "a later request still runs per-monitor-v2 once it is set",
		check({ dpi }) {
			expect(dpi.afterSet.awareness).toBe("per-monitor-v2");
		},
	},
	{
		name: "a DPI-aware capture is larger than an unaware start's crop, and equal to an aware start's",
		check({ dpi, capture }) {
			const { aware, unaware } = capture;
			if (dpi.unaware.awareness === "unaware") {
				expect(Number(aware.width)).toBeGreaterThan(Number(unaware.width));
				expect(Number(aware.height)).toBeGreaterThan(Number(unaware.height));
			} else {
				expect(dpi.unaware.awareness).toBe("per-monitor");
				expect([aware.width, aware.height]).toEqual([
					unaware.width,
					unaware.height,
				]);
			}
		},
	},
	{
		name: "window facts name the process and class, and carry no title",
		check(a) {
			expect(String(a.facts.process)).toMatch(/\.exe$/i);
			expect(typeof a.facts.className).toBe("string");
			expect(Object.keys(a.facts)).not.toEqual(
				expect.arrayContaining(["title"]),
			);
			expect(Object.keys(a.facts)).not.toEqual(
				expect.arrayContaining(["name"]),
			);
		},
	},
	{
		name: "the Terminal, Run dialog and Explorer address bar facts each trip the refusal rule",
		check({ refused }) {
			const { terminal, runDialog, addressBar } = refused;
			if (terminal) {
				expect(terminal.process).toBe("WindowsTerminal.exe");
				expect(refusal(terminal, "keys")).toContain("take no input");
			}
			if (runDialog) {
				expect(runDialog.childIds).toContain(RUN_BOX_ID);
				expect(refusal(runDialog, "keys")).toContain("Run dialog");
			}
			if (addressBar) {
				expect(addressBar.targetChain).toContainEqual(
					expect.objectContaining({ automationId: ADDRESS_BOX_ID }),
				);
				expect(refusal(addressBar, "click")).toContain("address bar");
			}
		},
	},
];

async function answersFrom(ex: Executor): Promise<Answers> {
	try {
		const call = async (req: Reply): Promise<Reply> => ({
			...(await callExecutor(ex, req)),
		});
		const captureUnaware = await call({ op: "capture", hwnd: "desktop" });
		const dpiUnaware = await call({ op: "dpi" });
		const dpiAware = await call({ op: "dpi", set: true });
		const captureAware = await call({ op: "capture", hwnd: "desktop" });
		const dpiAfterSet = await call({ op: "dpi" });
		const windows = (await call({ op: "windows" })).windows as Reply[];
		const first = windows.find((w) => w.process);
		const terminal = windows.find((w) => w.process === "WindowsTerminal.exe");
		const explorer = windows.find((w) => w.className === "CabinetWClass");
		const refused: Answers["refused"] = {};
		if (terminal)
			refused.terminal = await call({ op: "facts", hwnd: terminal.hwnd });
		if (explorer) {
			const elements = ((
				await call({ op: "tree", hwnd: explorer.hwnd, ...STATE_CAPS })
			).elements ?? []) as Reply[];
			const box = elements.find((e) => e.automationId === ADDRESS_BOX_ID);
			if (box)
				refused.addressBar = await call({
					op: "facts",
					hwnd: explorer.hwnd,
					path: box.path,
				});
		}
		return {
			dpi: { unaware: dpiUnaware, aware: dpiAware, afterSet: dpiAfterSet },
			capture: { unaware: captureUnaware, aware: captureAware },
			facts: first ? await call({ op: "facts", hwnd: first.hwnd }) : {},
			refused,
		};
	} finally {
		ex.close();
	}
}

const r = recorded.responses;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-contract-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the recorded executor", () => {
	itNamesItsRecorder(recorded, "desktop-helper");
	const answers: Answers = {
		dpi: {
			unaware: r.dpiUnaware ?? {},
			aware: r.dpiAware ?? {},
			afterSet: r.dpiAfterSet ?? {},
		},
		capture: { unaware: r.captureUnaware ?? {}, aware: r.captureAware ?? {} },
		facts: r.terminal ?? {},
		refused: {
			terminal: r.terminal,
			runDialog: r.runDialog,
			addressBar: r.explorerAddressBar,
		},
	};
	for (const c of CASES) it(c.name, () => c.check(answers));

	it("records the unaware crop at 1536x1024", () => {
		expect(r.captureUnaware).toEqual({ width: 1536, height: 1024 });
	});

	it("records all three refused windows", () => {
		expect(Object.values(answers.refused)).toHaveLength(3);
		for (const facts of Object.values(answers.refused))
			expect(facts).toBeDefined();
	});
});

const SCENARIO: DesktopScenario = {
	dpiUnaware: r.dpiUnaware ?? {},
	dpiAware: r.dpiAware ?? {},
	captureUnaware: r.captureUnaware ?? {},
	captureAware: r.captureAware ?? {},
	replies: {
		windows: { windows: [r.terminal] },
		facts: r.terminal ?? {},
	},
};

describe("the fake powershell.exe", () => {
	const got: { answers?: Answers } = {};
	beforeAll(async () => {
		const { bin, wslpath } = writeDesktopPowershell(
			path.join(dir, "fake"),
			SCENARIO,
		);
		vi.stubEnv("WFC_WSLPATH", wslpath);
		got.answers = await answersFrom(await startExecutor({ bin }));
		vi.unstubAllEnvs();
	});
	for (const c of CASES) it(c.name, () => c.check(got.answers as Answers));
});

describe("the in-process fake executor", () => {
	const got: { answers?: Answers } = {};
	beforeAll(async () => {
		got.answers = await answersFrom(fakeDesktopExecutor(SCENARIO).executor);
	});
	for (const c of CASES) it(c.name, () => c.check(got.answers as Answers));
});

describe("the in-process fake executor, on a host that starts per-monitor aware", () => {
	const got: { answers?: Answers } = {};
	beforeAll(async () => {
		got.answers = await answersFrom(
			fakeDesktopExecutor({
				...SCENARIO,
				dpiUnaware: { awareness: "per-monitor" },
				captureUnaware: SCENARIO.captureAware,
			}).executor,
		);
	});
	for (const c of CASES) it(c.name, () => c.check(got.answers as Answers));
});

const live = (() => {
	try {
		fs.accessSync(REAL);
		return !process.env.CI;
	} catch {
		return false;
	}
})();

describe.skipIf(!live)(
	"the live powershell.exe, which opens no window, so the Run dialog drifts only on re-recording",
	() => {
		const got: { answers?: Answers } = {};
		beforeAll(async () => {
			got.answers = await answersFrom(await startExecutor({ bin: REAL }));
		}, 60_000);
		for (const c of CASES) it(c.name, () => c.check(got.answers as Answers));
		it("skips by name where no Windows Terminal was open for the refusal case", ({
			skip,
		}) => {
			if (!got.answers?.refused.terminal) skip("no Windows Terminal open");
		});
		it("skips by name where no Explorer window was open for the refusal case", ({
			skip,
		}) => {
			if (!got.answers?.refused.addressBar) skip("no Explorer window open");
		});
	},
);
