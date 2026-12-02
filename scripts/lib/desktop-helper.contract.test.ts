// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startExecutor } from "./desktop-executor.mts";
import { writeDesktopPowershell } from "./desktop-powershell-fake";
import {
	itNamesItsRecorder,
	type Recording,
	readRecording,
} from "./windows-tool-recording-testkit";

type Reply = Record<string, unknown>;
interface Answers {
	dpi: { unaware: Reply; aware: Reply };
	capture: { unaware: Reply; aware: Reply };
	facts: Reply;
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
		name: "a DPI-aware capture is larger than the unaware crop on both sides",
		check({ capture }) {
			expect(Number(capture.aware.width)).toBeGreaterThan(
				Number(capture.unaware.width),
			);
			expect(Number(capture.aware.height)).toBeGreaterThan(
				Number(capture.unaware.height),
			);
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
];

async function answersFrom(bin: string): Promise<Answers> {
	const ex = await startExecutor({ bin });
	try {
		const call = async (req: Reply) => (await ex.call(req)) as Reply;
		const captureUnaware = await call({ op: "capture", hwnd: "desktop" });
		const dpiUnaware = await call({ op: "dpi" });
		const dpiAware = await call({ op: "dpi", set: true });
		const captureAware = await call({ op: "capture", hwnd: "desktop" });
		const windows = (await call({ op: "windows" })).windows as Reply[];
		const first = windows.find((w) => w.process);
		return {
			dpi: { unaware: dpiUnaware, aware: dpiAware },
			capture: { unaware: captureUnaware, aware: captureAware },
			facts: first ? await call({ op: "facts", hwnd: first.hwnd }) : {},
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
		dpi: { unaware: r.dpiUnaware ?? {}, aware: r.dpiAware ?? {} },
		capture: { unaware: r.captureUnaware ?? {}, aware: r.captureAware ?? {} },
		facts: r.terminal ?? {},
	};
	for (const c of CASES) it(c.name, () => c.check(answers));

	it("records the unaware crop at 1536x1024", () => {
		expect(r.captureUnaware).toEqual({ width: 1536, height: 1024 });
	});
});

describe("the fake executor", () => {
	const got: { answers?: Answers } = {};
	beforeAll(async () => {
		const { bin } = writeDesktopPowershell(path.join(dir, "fake"), {
			dpiUnaware: r.dpiUnaware ?? {},
			dpiAware: r.dpiAware ?? {},
			captureUnaware: r.captureUnaware ?? {},
			captureAware: r.captureAware ?? {},
			replies: {
				windows: { windows: [r.terminal] },
				facts: r.terminal ?? {},
			},
		});
		got.answers = await answersFrom(bin);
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

describe.skipIf(!live)("the live powershell.exe", () => {
	const got: { answers?: Answers } = {};
	beforeAll(async () => {
		got.answers = await answersFrom(REAL);
	}, 60_000);
	for (const c of CASES) it(c.name, () => c.check(got.answers as Answers));
});
