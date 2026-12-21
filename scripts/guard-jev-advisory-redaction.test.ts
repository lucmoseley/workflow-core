// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	answering,
	ask,
	buildCallable,
	dir,
	HAS_GITLEAKS,
	PLAIN,
	readLogLines,
	run,
	saidBy,
	WITH_SECRET,
} from "./lib/jev-advisory-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe.skipIf(!HAS_GITLEAKS)("the redaction sweep", () => {
	it("sends nothing where gitleaks finds a secret in the message", async () => {
		const { res, asks } = await ask(WITH_SECRET, 0.99, {
			WFC_GITLEAKS: "gitleaks",
		});
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-redaction");
		expect(readLogLines()[0].why).toBe("finding");
	});

	it("runs the sweep before every egress, not only the first", async () => {
		const { base } = await answering(0.9);
		const env = buildCallable(base, { WFC_GITLEAKS: "gitleaks" });
		await run(PLAIN, env);
		await run(WITH_SECRET, env);
		expect(readLogLines().map((l) => l.outcome)).toEqual([
			"flagged",
			"skipped-redaction",
		]);
	});

	it("writes the message nowhere on disk, clean or not", async () => {
		const tmp = path.join(dir, ".claude", "tmp");
		fs.mkdirSync(tmp, { recursive: true });
		await ask(PLAIN, 0.9, { WFC_GITLEAKS: "gitleaks" });
		await ask(WITH_SECRET, 0.9, { WFC_GITLEAKS: "gitleaks" });
		const holding = fs
			.readdirSync(tmp, { withFileTypes: true })
			.filter((e) => e.isFile())
			.map((e) => fs.readFileSync(path.join(tmp, e.name), "utf8"))
			.filter((text) => text.includes(PLAIN) || text.includes(WITH_SECRET));
		expect(holding).toEqual([]);
	});

	it("passes the message on stdin rather than as a path argument", async () => {
		const seen = path.join(dir, "sweep-argv.txt");
		const stdinSeen = path.join(dir, "sweep-stdin.txt");
		const recorder = path.join(dir, "gitleaks-recorder");
		fs.writeFileSync(
			recorder,
			`#!/bin/sh\nprintf '%s\\n' "$@" > ${shellQuote(seen)}\ncat > ${shellQuote(stdinSeen)}\nexit 0\n`,
			{ mode: 0o755 },
		);
		await ask(PLAIN, 0.2, { WFC_GITLEAKS: recorder });
		expect(fs.readFileSync(seen, "utf8").trim().split("\n")[0]).toBe("stdin");
		expect(fs.readFileSync(stdinSeen, "utf8")).toBe(PLAIN);
		expect(fs.readFileSync(seen, "utf8")).not.toContain(".claude/tmp");
	});
});

describe("a machine with no gitleaks", () => {
	it("treats the absent binary as a finding and sends nothing", async () => {
		const { res, asks } = await ask(PLAIN, 0.99, {
			WFC_GITLEAKS: path.join(dir, "no-such-gitleaks"),
		});
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-redaction");
		expect(readLogLines()[0].why).toBe("unswept");
	});

	it("treats a sweep that never returns as a finding", async () => {
		const hang = path.join(dir, "gitleaks-hang");
		fs.writeFileSync(hang, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
		const { res, asks } = await ask(PLAIN, 0.99, {
			WFC_GITLEAKS: hang,
			WFC_JEV_SWEEP_MS: "500",
		});
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-redaction");
		expect(readLogLines()[0].why).toBe("unswept");
	}, 20_000);
});

// #227
describe("a gitleaks too old to carry `stdin`", () => {
	function refusesEverything(): string {
		const file = path.join(dir, "gitleaks-no-stdin");
		fs.writeFileSync(file, "#!/bin/sh\ncat >/dev/null\nexit 1\n", {
			mode: 0o755,
		});
		return file;
	}

	it("sends nothing and logs the sweep as unswept, not as a finding", async () => {
		const { res, asks } = await ask(PLAIN, 0.99, {
			WFC_GITLEAKS: refusesEverything(),
		});
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-redaction");
		expect(readLogLines()[0].why).toBe("unswept");
	});

	it("still calls a real finding a finding, the probe coming back clean", async () => {
		const file = path.join(dir, "gitleaks-finds");
		fs.writeFileSync(
			file,
			'#!/bin/sh\nif [ -n "$(cat)" ]; then exit 1; fi\nexit 0\n',
			{ mode: 0o755 },
		);
		const { res, asks } = await ask(PLAIN, 0.99, { WFC_GITLEAKS: file });
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-redaction");
		expect(readLogLines()[0].why).toBe("finding");
	});
});
