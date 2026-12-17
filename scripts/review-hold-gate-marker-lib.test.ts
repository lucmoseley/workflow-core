// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	git,
	holdRepoPerCase,
	marker,
	runMarkerLib,
	scratch,
} from "./lib/review-hold-gate-testkit.ts";

holdRepoPerCase();

describe("review-hold-gate.js — the marker's other readers", () => {
	it.each([
		["a standard review's marker, without the hold's lines", ""],
		[
			"a marker carrying the hold's lines",
			"tier=escalated\nareas=secrets\ntree=abc\n",
		],
	])("leaves %s valid to pass_valid", (_, extra) => {
		const head = git("rev-parse", "HEAD");
		fs.mkdirSync(path.dirname(marker()), { recursive: true });
		fs.writeFileSync(marker(), `base=${head}\nfindings=0\n${extra}`);
		const r = runMarkerLib(`pass_valid "$1" "$2"`, [marker(), head]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it.each([
		["a, c", "b\n", 0],
		["a, b, c", "", 1],
	])(
		"marker_unlisted against paths=%s prints %j and exits %i (#1840)",
		(paths, out, status) => {
			fs.mkdirSync(path.dirname(marker()), { recursive: true });
			fs.writeFileSync(marker(), `paths=${paths}\n`);
			const r = runMarkerLib(`marker_unlisted "$1" paths`, [marker()], {
				input: "a\nb\n",
			});
			expect(r.stdout).toBe(out);
			expect(r.status).toBe(status);
		},
	);

	it("marker_unlisted exits 2 where its filter faults", () => {
		const bin = path.join(scratch, "failing-grep");
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, "grep"), "#!/bin/sh\nexit 2\n", {
			mode: 0o755,
		});
		fs.mkdirSync(path.dirname(marker()), { recursive: true });
		fs.writeFileSync(marker(), "paths=a\n");
		const r = runMarkerLib(`marker_unlisted "$1" paths`, [marker()], {
			input: "a\nb\n",
			env: { PATH: `${bin}:${process.env.PATH}` },
		});
		expect(r.stdout).toBe("");
		expect(r.status).toBe(2);
	});
});
