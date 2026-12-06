// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeProcRoot, writeCwd } from "./proc-fake.ts";
import {
	readPinnedCopyOrSay,
	readRunningProgram,
} from "./refill-control-code.js";

const PID = 4242;
const ARGV = "node scripts/refill-loop.js run";

let fake: ReturnType<typeof makeProcRoot>;

beforeEach(() => {
	fake = makeProcRoot();
	vi.stubEnv("WFC_PROC", fake.root);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fake.remove();
});

describe("readRunningProgram (#5571)", () => {
	it("resolves the loop program against the process's cwd", () => {
		fake.proc(PID, { argv: ARGV });
		writeCwd(fake.root, String(PID), fake.root);
		expect(readRunningProgram(PID)).toEqual({
			program: path.join(fake.root, "scripts/refill-loop.js"),
		});
	});

	it("names the command line that runs no loop program", () => {
		fake.proc(PID, { argv: "node other.js" });
		expect(readRunningProgram(PID)).toEqual({
			unread: `pid ${PID} runs no refill-loop.js: "node other.js"`,
		});
	});

	it("says a pid with no /proc entry is gone", () => {
		expect(readRunningProgram(PID)).toEqual({ unread: `pid ${PID} is gone` });
	});
});

describe("readPinnedCopyOrSay (#7110)", () => {
	let refillDir: string;
	const pinDir = () =>
		path.join(refillDir, ".refill-loop-code", "a".repeat(40));
	const writeScript = (dir: string, name: string) => {
		fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
		const file = path.join(dir, "scripts", name);
		fs.writeFileSync(file, "");
		return fs.realpathSync(file);
	};
	const readSilent = (self: string) =>
		readPinnedCopyOrSay(self, (line) => {
			throw new Error(`said: ${line}`);
		});
	const pin = () => {
		writeScript(pinDir(), "refill-loop.js");
		fs.symlinkSync(pinDir(), path.join(refillDir, ".refill-loop-code.current"));
	};

	beforeEach(() => {
		refillDir = fs.mkdtempSync(path.join(os.tmpdir(), "pinned-copy-"));
		vi.stubEnv("WFC_REFILL_DIR", refillDir);
	});

	afterEach(() => {
		fs.rmSync(refillDir, { recursive: true, force: true });
	});

	it("names the boot link's copy of a script run from elsewhere", () => {
		pin();
		const pinned = writeScript(pinDir(), "refill-panel.js");
		const self = writeScript(
			path.join(refillDir, "checkout"),
			"refill-panel.js",
		);
		expect(readSilent(self)).toBe(pinned);
	});

	it("names nothing for the pinned copy itself", () => {
		pin();
		const pinned = writeScript(pinDir(), "refill-panel.js");
		expect(readSilent(pinned)).toBeNull();
	});

	it("names nothing where the pin carries no such script", () => {
		pin();
		const self = writeScript(
			path.join(refillDir, "checkout"),
			"refill-panel.js",
		);
		expect(readSilent(self)).toBeNull();
	});

	it("names nothing where no loop is pinned", () => {
		const self = writeScript(
			path.join(refillDir, "checkout"),
			"refill-panel.js",
		);
		expect(readSilent(self)).toBeNull();
	});

	it("names the failed read and runs its own copy where the pin will not read", () => {
		const self = writeScript(
			path.join(refillDir, "checkout"),
			"refill-panel.js",
		);
		const link = path.join(refillDir, ".refill-loop-code.current");
		fs.symlinkSync(link, link);
		const said: string[] = [];
		expect(readPinnedCopyOrSay(self, (line) => said.push(line))).toBeNull();
		expect(said).toEqual([
			expect.stringMatching(
				/^refill-panel\.js: no pinned copy read, running .*: ELOOP/,
			),
		]);
	});
});
