// @vitest-environment node
// full-sweep-only: #6064

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rows, scan } from "./count-guard-fires.js";
import { readRunningHooks } from "./lib/core-hooks.js";
import { ROOT } from "./lib/count-guard-fires-testkit.ts";
import { readManifest } from "./lib/guard-cores.js";
import {
	hostNeedlesFile,
	readNeedles,
	registeredGuards,
	registryDrift,
	subjectsFor,
} from "./lib/guard-fires.js";
import { needleDrift } from "./lib/needle-corpus.js";
import { emissionMatches, RULE_ARG_RE } from "./lib/rule-emission-calls.js";

const needles = JSON.parse(
	fs.readFileSync(
		path.join(ROOT, "scripts", "guard-fire-needles.json"),
		"utf8",
	),
);
const settings = { hooks: readRunningHooks(ROOT) };
const registeredKeys = [
	...new Set(registeredGuards(settings).map((r: { key: string }) => r.key)),
];
function readInjectedRuleIds(): [string, string][] {
	const out: [string, string][] = [];
	const manifest = readManifest(
		path.join(ROOT, "scripts", "lib", "guard-cores.json"),
	) as Record<string, { core: string }[]>;
	for (const { core } of Object.values(manifest).flat()) {
		const src = fs.readFileSync(
			path.join(ROOT, "scripts", "lib", core),
			"utf8",
		);
		for (const m of emissionMatches(src))
			for (const [, id] of (m[1] as string).matchAll(RULE_ARG_RE))
				out.push(["guard-dispatch.js", id as string]);
	}
	return out;
}
function needleForInjectedRule(
	file: string,
	id: string,
): { id: string; kind?: string } | undefined {
	const fragment = fs.readFileSync(
		path.join(ROOT, "docs", "agents", "rules", `${id}.txt`),
		"utf8",
	);
	const entry = needles.guards[file];
	return (entry?.needles ?? []).find(
		(n: { text: string | string[] }) =>
			typeof n.text === "string" && fragment.includes(n.text),
	);
}

describe("the guard set is derived from the core's registration", () => {
	it("gives every registered hook an entry, so a new hook cannot arrive uncounted", () => {
		expect(registryDrift(needles, settings).unkeyed).toEqual([]);
	});

	it("registers no entry for a hook the core does not run", () => {
		expect(registryDrift(needles, settings).stale).toEqual([]);
	});

	it("names a hook wired with no entry, rather than counting it as zero", () => {
		const withNewHook = {
			hooks: {
				...settings.hooks,
				PreToolUse: [
					...settings.hooks.PreToolUse,
					{
						matcher: "Bash",
						hooks: [
							{ command: '"$CLAUDE_PROJECT_DIR"/scripts/guard-brand-new.sh' },
						],
					},
				],
			},
		};
		expect(registryDrift(needles, withNewHook).unkeyed).toEqual([
			"guard-brand-new.sh",
		]);
	});

	it("scans every keyed guard and every candidate", () => {
		const subjects = subjectsFor(needles, settings);
		const ids = subjects.map((s: { id: string }) => s.id);
		const keyed = registeredKeys.filter(
			(k) => needles.guards[k as string].needles.length,
		);
		for (const k of keyed) expect(ids).toContain(`guard:${k}`);
		for (const c of Object.keys(needles.candidates))
			if (needles.candidates[c].needles.length > 0)
				expect(ids).toContain(`cand:${c}`);
	});

	it("refuses the cli route on guards and allows it on candidates", () => {
		const subjects = subjectsFor(needles, settings);
		for (const s of subjects) {
			if (s.id.startsWith("guard:")) expect(s.routes).toEqual(["hook", "deny"]);
			else expect(s.routes).toBeUndefined();
		}
	});

	it("names an entry with no needles as silent rather than leaving it blank", () => {
		for (const [key, entry] of Object.entries<{
			needles: unknown[];
			silent?: string;
		}>(needles.guards)) {
			if (entry.needles.length > 0) continue;
			expect(
				entry.silent,
				`${key} has no needles and no silent note`,
			).toBeTruthy();
		}
	});
});

describe("every rule a guard injects has a needle of its own", () => {
	const injected = readInjectedRuleIds();

	it("finds the injections at all, so a green run is not an empty list", () => {
		expect(injected.length).toBeGreaterThan(15);
	});

	it.each(injected)("%s injects %s, and a needle matches it", (file, id) => {
		expect(needles.guards[file], `${file} has no registry entry`).toBeTruthy();
		expect(
			needleForInjectedRule(file, id),
			`no needle under ${file} matches any text in ${id}.txt`,
		).toBeTruthy();
	});

	it.each(injected)('%s\'s needle for %s is kind "inject"', (file, id) => {
		expect(
			needleForInjectedRule(file, id)?.kind,
			`${file}'s needle for ${id}`,
		).toBe("inject");
	});
});

describe("every needle's kind is one of the defined values", () => {
	const knownKinds = new Set(["deny", "warn", "notice", "block", "inject"]);
	const all: [string, string, string][] = [];
	for (const [key, entry] of Object.entries<{
		needles?: Array<{ id: string; kind?: string }>;
	}>(needles.guards))
		for (const n of entry.needles ?? [])
			all.push([key, n.id, n.kind as string]);

	it("finds a needle count consistent with the registry, so a green run is not vacuous", () => {
		expect(all.length).toBeGreaterThan(100);
	});

	it.each(all)("%s/%s's kind %s is a defined value", (_key, _id, kind) => {
		expect(knownKinds.has(kind), kind).toBe(true);
	});
});

describe("a needle's routes", () => {
	it("names only routes its subject already allows", () => {
		for (const subject of subjectsFor(needles, settings))
			for (const n of subject.needles) {
				if (!n.routes) continue;
				expect(
					n.routes.length,
					`${subject.id}/${n.id} has empty routes`,
				).toBeGreaterThan(0);
				for (const r of n.routes)
					expect(subject.routes, `${subject.id}/${n.id}`).toContain(r);
			}
	});
});

describe("a needle's core", () => {
	it("names a core the dispatcher runs on every dispatcher needle but the shared git settings' own", () => {
		const names = new Set(
			Object.values<Array<{ name: string }>>(
				readManifest(path.join(ROOT, "scripts", "lib", "guard-cores.json")),
			)
				.flat()
				.map((r) => r.name),
		);
		const dispatcher = needles.guards["guard-dispatch.js"].needles;
		expect(dispatcher.length).toBeGreaterThan(0);
		expect(
			dispatcher
				.filter((n: { core: string }) => !names.has(n.core))
				.map((n: { id: string; core: string }) => [n.id, n.core]),
		).toEqual([["shared-git-settings", "guard-dispatch"]]);
	});

	it("is carried by no needle of a guard other than the dispatcher", () => {
		for (const [key, entry] of Object.entries<{
			needles?: Array<{ id: string; core?: string }>;
		}>(needles.guards))
			if (key !== "guard-dispatch.js")
				for (const n of entry.needles ?? [])
					expect(n.core, `${key}/${n.id}`).toBeUndefined();
	});
});

describe("every needle is text this repo still prints", () => {
	it("leaves no needle keyed on text the tree does not print", () => {
		const registry = path.join("scripts", "guard-fire-needles.json");
		const { broken, failOpen } = needleDrift({
			root: ROOT,
			landing: [registry],
			readHead: (rel: string) => (rel === registry ? "{}" : null),
		});
		expect(failOpen).toBe(null);
		expect(broken).toEqual([]);
	});
});

describe("readNeedles", () => {
	const coreKey = Object.keys(needles.guards)[0];
	let root: string;
	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-needles-"));
	});
	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});
	const hostHolding = (host: object) => {
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(hostNeedlesFile(root), JSON.stringify(host));
		return readNeedles(root);
	};

	it("folds the host's guards into the core's, keeping the core's candidates", () => {
		const {
			needles: merged,
			hostKeys,
			clashes,
			extra,
		} = hostHolding({ guards: { "b.sh": { needles: [] } } });
		expect(Object.keys(merged.guards ?? {})).toEqual([
			...Object.keys(needles.guards),
			"b.sh",
		]);
		expect(merged.candidates).toEqual(needles.candidates);
		expect(hostKeys).toEqual(["b.sh"]);
		expect(clashes).toEqual([]);
		expect(extra).toEqual([]);
	});

	it("returns the core unchanged where there is no host file", () => {
		const { needles: merged, hostKeys, clashes, extra } = readNeedles(root);
		expect(merged).toEqual(needles);
		expect([hostKeys, clashes, extra]).toEqual([[], [], []]);
	});

	it("names a key both files carry as a clash", () => {
		expect(
			hostHolding({ guards: { [coreKey]: { needles: [] } } }).clashes,
		).toEqual([coreKey]);
	});
});

describe("rows", () => {
	const scanned = scan([], [], false);

	it("leads with the flagged candidate even when the registry lists it last", () => {
		const registry = {
			guards: {},
			candidates: {
				C1: { span: "first in file", needles: [{ id: "n", text: "x" }] },
				C4ii: {
					span: "flagged",
					leads: true,
					needles: [{ id: "n", text: "y" }],
				},
			},
		};
		const { candidates } = rows(registry, { hooks: {} }, scanned);
		expect(candidates.map((c: { id: string }) => c.id)).toEqual(["C4ii", "C1"]);
	});

	const narrowed = {
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: [
						{ command: "$CLAUDE_PROJECT_DIR/scripts/g.sh", if: "Bash(*cat *)" },
						{ command: "$CLAUDE_PROJECT_DIR/scripts/g.sh", if: "Bash(*sed *)" },
					],
				},
				{
					matcher: "Read",
					hooks: [{ command: "$CLAUDE_PROJECT_DIR/scripts/g.sh" }],
				},
			],
		},
	};

	it("names each narrowing, so a multiply-registered guard reads as distinct rows", () => {
		const { guards } = rows({ guards: {} }, narrowed, scanned);
		expect(guards).toHaveLength(1);
		expect(guards[0].events).toEqual([
			"PreToolUse:Bash if Bash(*cat *)",
			"PreToolUse:Bash if Bash(*sed *)",
			"PreToolUse:Read",
		]);
	});

	it("collapses two registrations that differ in nothing a reader can see", () => {
		const twice = {
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [
							{
								command: "$CLAUDE_PROJECT_DIR/scripts/g.sh",
								if: "Bash(*cat *)",
							},
							{
								command: "$CLAUDE_PROJECT_DIR/scripts/g.sh",
								if: "Bash(*cat *)",
							},
						],
					},
				],
			},
		};
		const { guards } = rows({ guards: {} }, twice, scanned);
		expect(guards[0].events).toEqual(["PreToolUse:Bash if Bash(*cat *)"]);
	});
});

describe("scan", () => {
	let corpus: string;
	beforeEach(() => {
		corpus = fs.mkdtempSync(path.join(os.tmpdir(), "guard-fires-scan-"));
	});
	afterEach(() => {
		fs.rmSync(corpus, { recursive: true, force: true });
	});

	it("names a transcript it could not open, rather than passing over it", () => {
		const shut = path.join(corpus, "shut.jsonl");
		fs.writeFileSync(shut, "{}\n");
		fs.chmodSync(shut, 0o000);
		const result = scan([{ file: shut, tier: "main" }], [], false);
		expect(result.unreadable).toEqual([shut]);
		fs.chmodSync(shut, 0o600);
	});
});
