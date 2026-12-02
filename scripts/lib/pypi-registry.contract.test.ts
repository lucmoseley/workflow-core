// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { denyOf } from "./decision-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { decide } from "./pip-install.js";
import { buildHostPorts } from "./pip-install-host.js";
import {
	buildPassingPyPI,
	type Get,
	type PyPI,
	pypiAnswer,
	statsAnswer,
	statusAnswer,
	writePyPIStub,
} from "./pypi-registry-fake.ts";
import { fakeTreePorts } from "./tree-ports-fake.ts";

type Port = "pypi" | "status" | "stats";
type Real = "live" | "cut" | "absent";

const URLS: Record<Port, (name: string) => string> = {
	pypi: (name) => `https://pypi.org/pypi/${encodeURIComponent(name)}/json`,
	status: (name) => `https://pypi.org/simple/${encodeURIComponent(name)}/`,
	stats: (name) =>
		`https://pypistats.org/api/packages/${encodeURIComponent(name)}/recent`,
};

const PASSING = buildPassingPyPI(Date.now());

const DEAD = "http://127.0.0.1:9";

const CASES: {
	what: string;
	pkg: string;
	reg: PyPI;
	ports: Port[];
	verdict: RegExp | null;
	real: Real;
}[] = [
	{
		what: "a known package",
		pkg: "playwright",
		reg: PASSING,
		ports: ["pypi", "status", "stats"],
		verdict: null,
		real: "live",
	},
	{
		what: "a package with no upload in five years",
		pkg: "toml",
		reg: {
			...PASSING,
			latest: "2020-11-01T01:40:22.204866Z",
		},
		ports: ["pypi"],
		verdict: /^`toml` last had a file published \d+ days ago/,
		real: "live",
	},
	{
		what: "a package its maintainers archived",
		pkg: "typed-ast",
		reg: { ...PASSING, status: "archived" },
		ports: ["status"],
		verdict: /^PyPI marks `typed-ast` as `archived` \(PEP 792\)/,
		real: "live",
	},
	{
		what: "a made-up name",
		pkg: "wfc-contract-no-such-package-5232",
		reg: { created: "404", downloads: "404" },
		ports: ["pypi", "stats"],
		verdict:
			/^(No package named|`wfc-contract-no-such-package-5232` was downloaded 0)/,
		real: "live",
	},
	{
		what: "an unreachable PyPI",
		pkg: "playwright",
		reg: { created: "FAIL", downloads: "FAIL" },
		ports: ["pypi", "status", "stats"],
		verdict: /^PyPI could not be reached/,
		real: "cut",
	},
	{
		what: "a curl that will not start",
		pkg: "playwright",
		reg: { created: "MISSING", downloads: "MISSING" },
		ports: ["pypi", "status", "stats"],
		verdict: /^PyPI could not be reached/,
		real: "absent",
	},
];

function verdictOf(port: Port, pkg: string, answer: Get): string | null {
	const ctx = fakeKitContext({
		tree: () => fakeTreePorts({}),
		pypi: () => pypiAnswer(PASSING),
		status: () => statusAnswer(PASSING),
		stats: () => statsAnswer(PASSING),
		[port]: () => answer,
		now: () => Date.now(),
		startedAt: () => Date.now(),
		allowNewPackage: false,
	});
	return denyOf(decide(`pip install --only-binary :all: ${pkg}`, ctx)) ?? null;
}

function shapeOf(answer: Get): unknown {
	if ("missing" in answer) return "missing";
	let body: unknown;
	try {
		body = JSON.parse(answer.body);
	} catch {
		return { code: answer.code, body: answer.body === "" ? "" : "text" };
	}
	if (body === null || typeof body !== "object")
		return { code: answer.code, body: typeof body };
	const b = body as Record<string, unknown>;
	if ("releases" in b) {
		const files = Object.values(b.releases as object).flat() as Record<
			string,
			unknown
		>[];
		return {
			code: answer.code,
			releases: [...new Set(files.map((f) => typeof f.upload_time_iso_8601))],
		};
	}
	if ("meta" in b) {
		const marker = b["project-status"] as Record<string, unknown> | undefined;
		return { code: answer.code, status: typeof marker?.status };
	}
	if ("data" in b)
		return {
			code: answer.code,
			lastMonth: typeof (b.data as Record<string, unknown>).last_month,
		};
	return { code: answer.code, body: "object" };
}

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "pypi-registry-"));
	for (const v of ["WFC_CURL", "no_proxy", "NO_PROXY"])
		vi.stubEnv(v, undefined);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const realAnswer = (port: Port, c: (typeof CASES)[number]) => {
	if (c.real === "cut") {
		vi.stubEnv("https_proxy", DEAD);
		vi.stubEnv("HTTPS_PROXY", DEAD);
	}
	if (c.real === "absent")
		vi.stubEnv("WFC_CURL", path.join(dir, "no-such-curl"));
	return buildHostPorts()[port](c.pkg);
};

const stubAnswer = (port: Port, c: (typeof CASES)[number]) => {
	for (const [k, v] of Object.entries(writePyPIStub(dir)(c.reg)))
		vi.stubEnv(k, v);
	const calls = path.join(dir, "calls.log");
	vi.stubEnv("STUB_CALLS", calls);
	const answer = buildHostPorts()[port](c.pkg);
	if ("missing" in answer) expect(fs.existsSync(calls)).toBe(false);
	else expect(fs.readFileSync(calls, "utf8")).toContain(URLS[port](c.pkg));
	return answer;
};

const FAKES: Record<Port, (reg: PyPI) => Get> = {
	pypi: pypiAnswer,
	status: statusAnswer,
	stats: statsAnswer,
};

const fakeAnswer = (port: Port, c: (typeof CASES)[number]) =>
	FAKES[port](c.reg);

let liveSkip: { reason: string | undefined } | undefined;
function liveSkipReason(): string | undefined {
	for (const url of Object.values(URLS).map((at) => at("playwright"))) {
		const code = readHttpStatus(url);
		const reason = unavailableReason(url, code);
		if (reason) return reason;
		if (code === null || code >= 400)
			return `PyPI or pypistats is unreachable: ${url}`;
	}
	return undefined;
}

function readHttpStatus(url: string): number | null {
	const { status, stdout } = spawnSync(
		"curl",
		// guess, #5232
		["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "8", url],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
	);
	return status === 0 ? Number(stdout) : null;
}

// guess, #6276
const UNAVAILABLE = new Set([429, 503]);

function unavailableReason(
	url: string,
	code: number | null,
): string | undefined {
	return code !== null && UNAVAILABLE.has(code)
		? `${url} is unavailable or throttling: HTTP ${code}`
		: undefined;
}

function comparisonSkipReason(
	port: Port,
	pkg: string,
	real: Get,
): string | undefined {
	if ("missing" in real) return undefined;
	const url = URLS[port](pkg);
	if (real.code !== null) return unavailableReason(url, real.code);
	return readHttpStatus(url) === null ? `no answer from ${url}` : undefined;
}

function checkPort(
	port: Port,
	c: (typeof CASES)[number],
	real: Get,
	skip: (reason: string) => void,
): void {
	const fake = fakeAnswer(port, c);
	expect(verdictOf(port, c.pkg, fake)).toEqual(
		c.verdict === null ? null : expect.stringMatching(c.verdict),
	);
	const alike = (answer: Get) => {
		expect(shapeOf(answer)).toEqual(shapeOf(fake));
		expect(verdictOf(port, c.pkg, answer)).toEqual(
			verdictOf(port, c.pkg, fake),
		);
	};
	alike(stubAnswer(port, c));
	const reason =
		c.real === "live" ? comparisonSkipReason(port, c.pkg, real) : undefined;
	if (reason) skip(reason);
	else alike(real);
}

describe("which live answers skip the comparison (#6276)", () => {
	const known = CASES.find((c) => c.what === "a known package");
	if (!known) throw new Error("no known-package case");

	it.each([429, 503])("skips, naming why, an HTTP %i", (code) => {
		const skip = vi.fn();
		checkPort("stats", known, { code, body: "text" }, skip);
		expect(skip).toHaveBeenCalledWith(
			`${URLS.stats(known.pkg)} is unavailable or throttling: HTTP ${code}`,
		);
	});

	it("compares, and fails on, any other answer that differs", () => {
		const skip = vi.fn();
		expect(() =>
			checkPort("stats", known, { code: 500, body: "text" }, skip),
		).toThrow(/expected .* to deeply equal/);
		expect(skip).not.toHaveBeenCalled();
	});
});

describe.each(CASES)("$what", (c) => {
	it.for(c.ports)(
		"%s answers alike from the real adapter, the stub and the in-process fake",
		// guess, #5402
		{ timeout: 40_000 },
		(port, ctx) => {
			if (c.real === "live") {
				liveSkip ??= { reason: liveSkipReason() };
				if (liveSkip.reason) return ctx.skip(liveSkip.reason);
			}
			checkPort(port, c, realAnswer(port, c), (reason) => ctx.skip(reason));
		},
	);
});
