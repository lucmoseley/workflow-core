// @vitest-environment node
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildDurableHolder,
	buildNoSessions,
	finished,
	freshSandbox,
	store,
} from "./arbiter-testkit";

const markersDir = () =>
	createRequire(__filename)("./marker-root.js").markersDir(sb.repo);

const sb = freshSandbox();

describe("pruneAll — the session-start sweep as one call (mantahostels#1796)", () => {
	const pastWeek = 8 * 24 * 60 * 60 * 1000;
	const pastDay = 25 * 60 * 60 * 1000;
	const pastBackstop = 49 * 60 * 60 * 1000;

	const age = (file: string, ms: number) => {
		const t = (Date.now() - ms) / 1000;
		fs.utimesSync(file, t, t);
	};
	const readSoleEntry = (dir: string) => path.join(dir, fs.readdirSync(dir)[0]);

	const seedAll = () => {
		finished(sb, "bob");

		const marker = path.join(markersDir(), ".concision-base-bob");
		fs.mkdirSync(path.dirname(marker), { recursive: true });
		fs.writeFileSync(marker, "");
		age(marker, pastDay);

		fs.mkdirSync(store.paths.snapshotsDir(), { recursive: true });
		const snapshot = store.paths.snapshot("bob");
		fs.writeFileSync(snapshot, "deadbeef scripts/x.py\n");
		age(snapshot, pastWeek);

		store.claimIssue(1796, { sessionId: "bob" });
		const claim = readSoleEntry(store.paths.issueClaimsDir());
		age(claim, pastWeek);

		store.recordWant("issue #1796", buildDurableHolder("bob"));
		const want = readSoleEntry(store.paths.wantsDir());
		age(want, pastBackstop);

		return { marker, snapshot, claim, want };
	};

	it("clears each aged table family, and the markers and issue claims, in one call", () => {
		const seeded = seedAll();
		store.pruneAll(buildNoSessions);
		for (const [family, file] of Object.entries(seeded))
			expect([family, fs.existsSync(file)]).toEqual([family, false]);
	});

	it("sweeps nothing and names each session-keyed family when the registry cannot be read (mantahostels#174)", () => {
		const seeded = seedAll();
		fs.rmSync(path.join(sb.home, "sessions"), { recursive: true, force: true });
		fs.writeFileSync(path.join(sb.home, "sessions"), "not a directory");

		store.pruneAll(buildNoSessions);

		for (const file of [seeded.marker, seeded.snapshot, seeded.claim])
			expect(fs.existsSync(file)).toBe(true);
		expect(fs.existsSync(seeded.want)).toBe(false);
		const log = fs.readFileSync(sb.errorLog(), "utf8");
		for (const family of ["pruneMarkers", "pruneSnapshots", "pruneIssueClaims"])
			expect(log).toContain(family);
	});
});
