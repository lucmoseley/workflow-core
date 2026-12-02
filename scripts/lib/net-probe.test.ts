// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { probeNetwork } from "./net-probe.js";
import { NET_PROBE_OFFLINE_LINE } from "./net-probe-fake.ts";
import { shellQuote } from "./sh-quote.mts";

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "net-probe-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function probe(code: number, stderr = "") {
	const file = path.join(dir, "probe");
	fs.writeFileSync(
		file,
		`#!/bin/bash\n${stderr ? `echo ${shellQuote(stderr)} >&2\n` : ""}exit ${code}\n`,
		{ mode: 0o755 },
	);
	return { ...process.env, WFC_NET_PROBE: file };
}

it("reads exit 0 as reachable", () => {
	expect(probeNetwork(probe(0))).toBeNull();
});

it("gives the child's stderr as the reason, else its exit", () => {
	expect(probeNetwork(probe(1, NET_PROBE_OFFLINE_LINE))).toBe(
		NET_PROBE_OFFLINE_LINE,
	);
	expect(probeNetwork(probe(3))).toBe("the probe exited 3");
});

it("reads a probe that will not start as unreachable, saying so", () => {
	expect(
		probeNetwork({ ...process.env, WFC_NET_PROBE: path.join(dir, "none") }),
	).toMatch(/^the probe did not run: /);
});
