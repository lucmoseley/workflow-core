// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { frontmatterValue } from "./frontmatter.mts";
import {
	buildPlanSettings,
	isOverflowSession,
	isRoutedAway,
	loadRouting,
	relaunchFlags,
	remapModel,
} from "./model-table.js";
import { runInProcess } from "./run-in-process.js";

const LIB = path.resolve(__dirname, "model-table.js");
const FIXTURE = path.resolve(
	__dirname,
	"../fixtures/model-routing/fixture.json",
);
const REAL = path.resolve(__dirname, "model-routing.json");

beforeEach(() => {
	vi.stubEnv("WFC_MODEL_ROUTING", FIXTURE);
});

const cli = (args: string[], routing = FIXTURE) =>
	runInProcess(LIB, args, {
		stdin: "",
		env: { ...process.env, WFC_MODEL_ROUTING: routing },
	});

const dispatched = (call: Record<string, unknown>, burn: boolean) => {
	const out = remapModel(call, burn)?.input ?? call;
	return `${out.model ?? ""}${out.effort ? ` · ${out.effort}` : ""}`;
};

interface Editable {
	classes: Record<string, string>;
	modes: Record<string, { route: Record<string, unknown> }>;
}

const readFixture = () => JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

const routingWith = (dir: string, edit: (f: Editable) => void) => {
	const f = readFixture();
	edit(f);
	const file = path.join(dir, `routing-${Math.random()}.json`);
	fs.writeFileSync(file, JSON.stringify(f));
	vi.stubEnv("WFC_MODEL_ROUTING", file);
};

const launched = (model: string) => {
	const r = cli(["launch", model]);
	expect(r.status, r.stderr).toBe(0);
	return r.stdout.trim();
};

describe("a named dispatch, routed by the mode's row", () => {
	it.each([
		["haiku", "haiku"],
		["sonnet", "opus"],
		["opus", "opus"],
		["fable", "fable · max"],
	])("standard: %s -> %s", (from, to) => {
		expect(dispatched({ model: from }, false)).toBe(to);
	});

	it.each([
		["haiku", "fable · high"],
		["sonnet", "sonnet · max"],
		["opus", "sonnet"],
		["fable", "haiku"],
	])("burn: %s -> %s", (from, to) => {
		expect(dispatched({ model: from }, true)).toBe(to);
	});

	it("replaces the call's effort where the row sets one, and keeps it where the row's is null", () => {
		expect(dispatched({ model: "opus", effort: "xhigh" }, false)).toBe(
			"opus · high",
		);
		expect(dispatched({ model: "opus", effort: "medium" }, true)).toBe(
			"sonnet · medium",
		);
		expect(remapModel({ model: "opus", effort: "high" }, false)).toBeNull();
	});

	it("counts a call naming no effort at the effort it runs at: its definition's, else modelSettings' for its model (#7536)", () => {
		expect(remapModel({ model: "haiku" }, false)).toBeNull();
		expect(
			remapModel({ model: "haiku", effort: "high" }, false),
		).not.toBeNull();
		expect(remapModel({ model: "fable" }, false)?.input.effort).toBe("max");
		expect(remapModel({ subagent_type: "code-reviewer" }, false)).toBeNull();
		expect(
			remapModel({ subagent_type: "code-reviewer", effort: "low" }, false),
		).not.toBeNull();
	});

	it("routes the code reviewer's definition-pinned model where the call names none", () => {
		expect(dispatched({ subagent_type: "wfc:code-reviewer" }, true)).toBe(
			"sonnet",
		);
	});

	it.each([
		["double-quoted", '---\nmodel: "opus"\n---\n'],
		["CRLF", "---\r\nmodel: opus\r\n---\r\n"],
	])(
		"reads a %s definition's model as written unquoted (#7391)",
		async (name, text) => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-def-"));
			try {
				fs.mkdirSync(path.join(root, ".claude", "agents"), { recursive: true });
				fs.writeFileSync(
					path.join(root, ".claude", "agents", `${name}.md`),
					text,
				);
				vi.stubEnv("WFC_SCRIPT_ROOT", root);
				vi.resetModules();
				const fresh = await import("./model-table.js");
				expect(fresh.remapModel({ subagent_type: name }, true)?.input).toEqual(
					fresh.remapModel({ subagent_type: name, model: "opus" }, true)?.input,
				);
				expect(fresh.remapModel({ subagent_type: name }, true)).not.toBeNull();
			} finally {
				vi.resetModules();
				fs.rmSync(root, { recursive: true, force: true });
			}
		},
	);

	it("reads a quoted, commented definition effort as written (#7536, #7391)", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-def-"));
		try {
			fs.mkdirSync(path.join(root, ".claude", "agents"), { recursive: true });
			fs.writeFileSync(
				path.join(root, ".claude", "agents", "pinned.md"),
				'---\nmodel: haiku\neffort: "high" # pinned\n---\n',
			);
			vi.stubEnv("WFC_SCRIPT_ROOT", root);
			vi.resetModules();
			const fresh = await import("./model-table.js");
			expect(
				fresh.remapModel({ subagent_type: "pinned" }, false)?.input,
			).toEqual(
				fresh.remapModel({ subagent_type: "pinned", effort: "high" }, false)
					?.input,
			);
			expect(
				fresh.remapModel({ subagent_type: "pinned" }, false),
			).not.toBeNull();
		} finally {
			vi.resetModules();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("leaves a dispatch unmoved where its definition names a model it does not know (#7391)", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-def-"));
		try {
			fs.mkdirSync(path.join(root, ".claude", "agents"), { recursive: true });
			fs.writeFileSync(
				path.join(root, ".claude", "agents", "foreign.md"),
				'---\nmodel: "gpt-4"\n---\n',
			);
			vi.stubEnv("WFC_SCRIPT_ROOT", root);
			vi.resetModules();
			const fresh = await import("./model-table.js");
			for (const burn of [false, true])
				expect(fresh.remapModel({ subagent_type: "foreign" }, burn)).toBeNull();
		} finally {
			vi.resetModules();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("reads a call's model by the one spelling rule, and never guesses at one it does not know", () => {
		expect(dispatched({ model: "test-opus-1[1m]" }, false)).toBe("opus · high");
		expect(remapModel({ model: "gpt-4" }, true)).toBeNull();
		expect(remapModel({ model: "claude-opus-5-5" }, true)).toBeNull();
	});
});

describe("remapModel — the table's transform over one Agent call", () => {
	it("moves the model and effort and carries every other field through", () => {
		const out = remapModel(
			{
				model: "haiku",
				prompt: "Do it.",
				description: "d",
				subagent_type: "general-purpose",
			},
			true,
		);
		expect(out?.input).toEqual({
			model: "fable",
			effort: "high",
			prompt: "Do it.",
			description: "d",
			subagent_type: "general-purpose",
		});
		expect(out?.note).toContain("Burn mode routes this dispatch from `haiku`");
		expect(out?.note).toContain("off` ends it");
		expect(remapModel({ model: "opus", effort: "low" }, false)?.note).toContain(
			"The standing model table routes this dispatch",
		);
	});

	it("credits burn mode only with a move its rows make that the standard rows do not (#5006)", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-same-"));
		routingWith(dir, (f) => {
			f.modes.burn.route.opus = f.modes.standard.route.opus;
		});
		try {
			const out = remapModel({ model: "opus", effort: "low" }, true);
			expect(out?.input.effort).toBe("high");
			expect(out?.note).toContain(
				"The standing model table routes this dispatch",
			);
			expect(out?.note).not.toContain("Burn mode");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it.each([
		["no model named", { prompt: "x" }],
		["an empty model", { model: "  ", prompt: "x" }],
		[
			"a fork, which ignores the field",
			{ model: "opus", subagent_type: "fork" },
		],
		["a non-object", "opus"],
		["null", null],
	])("is null for %s", (_name, input) => {
		expect(remapModel(input, true)).toBeNull();
		expect(remapModel(input, false)).toBeNull();
	});
});

describe("a dispatch inheriting a routed-away session model (#4992)", () => {
	it.each([
		["no model", {}],
		["a type pinning none", { subagent_type: "general-purpose" }],
		["`inherit`", { model: "inherit" }],
	])("pins %s to the standard row, in either mode", (_n, call) => {
		for (const burn of [false, true]) {
			const r = remapModel(call, burn, "test-sonnet-1[1m]");
			expect(r?.input.model).toBe("opus");
			expect(r?.input.effort).toBeUndefined();
			expect(r?.note).toContain("would have inherited");
		}
	});

	it("leaves it alone on a session not routed away, and on a fork", () => {
		expect(remapModel({}, true, "test-fable-1")).toBeNull();
		expect(remapModel({}, false, "test-fable-1")).toBeNull();
		expect(remapModel({}, false, "test-opus-2")).toBeNull();
		expect(remapModel({}, false, "")).toBeNull();
		expect(
			remapModel({ subagent_type: "fork" }, false, "test-sonnet-1"),
		).toBeNull();
	});
});

describe("a dispatch inheriting a superseded session model", () => {
	it("pins it to its alias's standard row, so it runs on the current id", () => {
		const r = remapModel({}, false, "test-opus-1[1m]");
		expect(r?.input.model).toBe("opus");
		expect(r?.input.effort).toBe("high");
	});
});

describe("a dispatch whose agent type has a per-class row", () => {
	let dir: string;
	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-class-"));
	});
	beforeEach(() =>
		routingWith(dir, (f) => {
			f.modes.burn.route.haiku = { to: "haiku", effort: "max" };
		}),
	);
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	it.each([
		["concision-reader", false],
		["concision-reader", true],
		["workflow-core:concision-reader", false],
		["workflow-core:concision-reader", true],
	])(
		"%s (burn %s) runs at the row's effort on its definition's model",
		(type, burn) => {
			expect(dispatched({ subagent_type: type }, burn)).toBe("haiku · high");
		},
	);

	it("overrides an effort the call names, and routes a named model by its per-model row", () => {
		const reader = { subagent_type: "concision-reader" };
		expect(dispatched({ ...reader, effort: "low" }, false)).toBe(
			"haiku · high",
		);
		expect(dispatched({ ...reader, model: "sonnet" }, false)).toBe(
			"opus · high",
		);
		expect(dispatched({ ...reader, model: "opus", effort: "max" }, true)).toBe(
			"sonnet · high",
		);
	});

	it("names the class row and the routing file in its note, and burn mode where it moved the model", () => {
		const note = remapModel({ subagent_type: "concision-reader" }, false)?.note;
		expect(note).toContain("`classes.concision-reader`");
		expect(note).toContain("model-routing.json");
		expect(note).not.toContain("Burn mode");
		vi.stubEnv("WFC_MODEL_ROUTING", FIXTURE);
		const burned = remapModel({ subagent_type: "concision-reader" }, true);
		expect(burned?.input).toMatchObject({ model: "fable", effort: "high" });
		expect(burned?.note).toContain("Burn mode routes its model");
	});

	it.each([
		["a type whose definition pins no model", { subagent_type: "unpinned" }],
		["`inherit`", { subagent_type: "concision-reader", model: "inherit" }],
	])(
		"routes %s off a routed-away session's model by its standard row, in either mode — #6225's review (a class hit skipped #4992's pin), paired with the not-routed-away case",
		(_n, call) => {
			routingWith(dir, (f) => {
				f.classes.unpinned = "high";
			});
			for (const burn of [false, true]) {
				const r = remapModel(call, burn, "test-sonnet-1[1m]");
				expect(r?.input).toMatchObject({ model: "opus", effort: "high" });
				expect(r?.note).toContain("would have inherited");
				expect(r?.note).toContain("`classes.");
			}
		},
	);

	it("leaves an inheriting dispatch's model alone on a session not routed away", () => {
		const r = remapModel(
			{ subagent_type: "concision-reader", model: "inherit" },
			false,
			"test-fable-1",
		);
		expect(r?.input).toMatchObject({ model: "inherit", effort: "high" });
		expect(r?.note).not.toContain("on `inherit`");
	});

	it("is null where the call already runs on the row's model at its effort", () => {
		expect(
			remapModel(
				{ subagent_type: "concision-reader", model: "haiku", effort: "high" },
				false,
			),
		).toBeNull();
	});

	it("leaves every other dispatch on its per-model row, and a fork alone", () => {
		expect(
			dispatched(
				{ subagent_type: "general-purpose", model: "haiku", effort: "max" },
				false,
			),
		).toBe("haiku · low");
		expect(
			dispatched({ subagent_type: "code-reviewer", effort: "max" }, false),
		).toBe("opus · high");
		expect(
			remapModel({ subagent_type: "fork", model: "haiku" }, false),
		).toBeNull();
	});

	it("routes the type by its per-model row alone once the table is empty", () => {
		routingWith(dir, (f) => {
			f.classes = {};
		});
		expect(remapModel({ subagent_type: "concision-reader" }, false)).toBeNull();
		expect(
			dispatched({ subagent_type: "concision-reader", effort: "max" }, false),
		).toBe("haiku · low");
	});
});

describe("the one spelling rule", () => {
	it.each([
		["opus", "opus"],
		["opus[1m]", "opus"],
		["test-opus-2", "opus"],
		["test-opus-2[1m]", "opus"],
		["test-opus-1", "opus"],
		["opusish[1m]", "opus"],
		[" test-haiku-0 ", "haiku"],
		["test-sonnet-0[1m]", "sonnet"],
		["claude-opus-5-5", ""],
		["opus[200k]", ""],
		["", ""],
	])("%s runs as %s", (spelling, alias) => {
		const r = cli(["alias", spelling]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(`${alias}\n`);
	});
});

describe("isRoutedAway — a model only the burn dispatch rows put work on", () => {
	it("holds for a model standard mode moves and burn mode runs on, in every spelling", () => {
		for (const s of ["sonnet", "test-sonnet-0[1m]", "test-sonnet-1"])
			expect(isRoutedAway(s)).toBe(true);
	});

	it("is false for a model standard mode keeps, or one burn mode never runs on", () => {
		for (const s of ["haiku", "test-fable-1", "opusish", "nonsense", ""])
			expect(isRoutedAway(s)).toBe(false);
	});
});

describe("relaunchFlags — a saved routed-away launch resumed on its standard row (#4992)", () => {
	it("moves the saved model to the standard row's launch spelling, joined or split, every other flag kept", () => {
		expect(
			relaunchFlags(["--name", "n", "--model", "test-sonnet-1[1m]"]),
		).toEqual(["--name", "n", "--model", "test-opus-2[1m]"]);
		expect(relaunchFlags(["--model=sonnet", "--name", "n"])).toEqual([
			"--model=test-opus-2[1m]",
			"--name",
			"n",
		]);
	});

	it("hands back the very array given where nothing moves", () => {
		for (const flags of [
			["--model", "test-haiku-1[1m]"],
			["--model", "test-fable-1"],
			["--name", "n"],
			["--model"],
		])
			expect(relaunchFlags(flags)).toBe(flags);
	});
});

describe("a superseded id, named in an alias's also list, launches and resumes on the alias's current id", () => {
	it("maps the old id, bare or 1M, to the current launch spelling", () => {
		expect(launched("test-opus-1")).toBe("test-opus-2[1m]");
		expect(launched("test-opus-1[1m]")).toBe("test-opus-2[1m]");
		expect(launched("test-haiku-0")).toBe("test-haiku-1[1m]");
	});

	it("leaves the alias and the current id as spelled", () => {
		for (const s of ["opus", "test-opus-2", "test-opus-2[1m]"])
			expect(launched(s)).toBe(s);
	});

	it("moves a saved superseded model on resume, every other flag kept", () => {
		expect(
			relaunchFlags(["--model", "test-opus-1[1m]", "--name", "n"]),
		).toEqual(["--model", "test-opus-2[1m]", "--name", "n"]);
	});
});

describe("buildPlanSettings — what the switch writes into every plan", () => {
	it("names the session's launch spelling, and each effort under the id and every other name", () => {
		expect(buildPlanSettings()).toEqual({
			model: "test-haiku-1[1m]",
			modelSettings: {
				"test-haiku-1": { effortLevel: "low" },
				"test-haiku-0": { effortLevel: "low" },
				"test-opus-2": { effortLevel: "high" },
				"test-opus-1": { effortLevel: "high" },
				opusish: { effortLevel: "high" },
			},
		});
	});
});

describe("isOverflowSession — burn mode never reaches an overflow seat", () => {
	it("holds only for the session id the variable is pinned to", () => {
		const env = { WFC_OVERFLOW_SESSION: "s1" };
		expect(isOverflowSession(env, "s1")).toBe(true);
		expect(isOverflowSession(env, "s2")).toBe(false);
		expect(isOverflowSession({}, "")).toBe(false);
	});
});

describe("the CLI half", () => {
	it("launch renders the row's target as its id with [1m]", () => {
		expect(launched("sonnet")).toBe("test-opus-2[1m]");
		expect(launched("test-sonnet-0[1m]")).toBe("test-opus-2[1m]");
	});

	it("launch keeps an alias or current id its row keeps on its own alias, or one it does not know, as given", () => {
		expect(launched("haiku")).toBe("haiku");
		expect(launched("test-haiku-1[1m]")).toBe("test-haiku-1[1m]");
		expect(launched("test-opus-2")).toBe("test-opus-2");
		expect(launched("fable")).toBe("fable");
		expect(launched("gpt-4")).toBe("gpt-4");
	});

	it("session reads an absent model as the routing file's session model", () => {
		expect(cli(["session", ""]).stdout.trim()).toBe("test-haiku-1[1m]");
		expect(cli(["session", "sonnet"]).stdout.trim()).toBe("test-opus-2[1m]");
	});

	it("alias prints the alias a spelling runs as, or nothing", () => {
		expect(cli(["alias", "opusish[1m]"]).stdout).toBe("opus\n");
		const none = cli(["alias", "gpt-4"]);
		expect(none.status).toBe(0);
		expect(none.stdout).toBe("\n");
	});

	it("admits on an overflow seat only the overflow alias and its current id, bare or 1M", () => {
		for (const s of ["opus", "opus[1m]", "test-opus-2", "test-opus-2[1m]"])
			expect(cli(["admits", s]).status, s).toBe(0);
		for (const s of ["test-opus-1", "opusish", "haiku", "opus[200k]"])
			expect(cli(["admits", s]).status, s).toBe(1);
	});

	it("settings prints the plans' writes as JSON", () => {
		const r = cli(["settings"]);
		expect(r.status).toBe(0);
		expect(JSON.parse(r.stdout).model).toBe("test-haiku-1[1m]");
	});

	it("an unknown mode or a missing argument exits 2", () => {
		expect(cli(["nonsense"]).status).toBe(2);
		expect(cli(["launch"]).status).toBe(2);
		expect(cli(["admits"]).status).toBe(2);
		expect(cli(["settings", "extra"]).status).toBe(2);
	});

	it("refuses any flag", () => {
		expect(cli(["launch", "haiku", "--x"]).status).toBe(2);
	});
});

describe("a routing file that will not load", () => {
	let dir: string;
	const write = (name: string, body: unknown) => {
		const file = path.join(dir, name);
		fs.writeFileSync(
			file,
			typeof body === "string" ? body : JSON.stringify(body),
		);
		return file;
	};
	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-"));
	});
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	it.each([
		["not JSON", () => "{", "will not read as JSON"],
		[
			"an alias missing from a mode",
			() => {
				const f = readFixture();
				delete f.modes.burn.route.sonnet;
				return f;
			},
			"modes.burn.route has no row for sonnet",
		],
		[
			"an unknown `to`",
			() => {
				const f = readFixture();
				f.modes.standard.route.opus.to = "gpt";
				return f;
			},
			"modes.standard.route.opus.to is not a known alias",
		],
		[
			"an effort that is no level",
			() => {
				const f = readFixture();
				f.modes.burn.route.haiku.effort = "huge";
				return f;
			},
			"modes.burn.route.haiku.effort",
		],
		[
			"a settings effort that is null",
			() => {
				const f = readFixture();
				f.modelSettings.haiku = null;
				return f;
			},
			"modelSettings.haiku is not an effort level",
		],
		[
			"no per-class table",
			() => {
				const f = readFixture();
				delete f.classes;
				return f;
			},
			"`classes` is missing",
		],
		[
			"a per-class row keyed by a fork",
			() => {
				const f = readFixture();
				f.classes = { fork: "high" };
				return f;
			},
			"classes.fork is not a bare agent-type name",
		],
		[
			"a per-class row keyed by a prefixed type",
			() => {
				const f = readFixture();
				f.classes = { "workflow-core:concision-reader": "high" };
				return f;
			},
			"classes.workflow-core:concision-reader is not a bare agent-type name",
		],
		[
			"a per-class effort that is no level",
			() => {
				const f = readFixture();
				f.classes = { "concision-reader": "huge" };
				return f;
			},
			"classes.concision-reader is not an effort level",
		],
		[
			"a name two aliases claim",
			() => {
				const f = readFixture();
				f.models.fable.also = ["opusish"];
				return f;
			},
			"`opusish` names both",
		],
	])("throws on %s, naming the file and the fault", (name, body, fault) => {
		const file = write(`${name.replace(/\W+/g, "-")}.json`, body());
		expect(() => loadRouting({ WFC_MODEL_ROUTING: file })).toThrow(`${file}: `);
		expect(() => loadRouting({ WFC_MODEL_ROUTING: file })).toThrow(fault);
		const r = cli(["launch", "opus"], file);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(fault);
	});

	it("loads an empty per-class table", () => {
		const f = readFixture();
		f.classes = {};
		const file = write("empty-classes.json", f);
		expect(loadRouting({ WFC_MODEL_ROUTING: file }).classes).toEqual({});
	});

	it("says a missing routing file cannot be read, not that it is bad JSON", () => {
		const file = path.join(dir, "absent.json");
		expect(() => loadRouting({ WFC_MODEL_ROUTING: file })).toThrow(
			`${file}: cannot be read — ENOENT`,
		);
	});
});

describe("the real routing file — its shape, never its values", () => {
	it("loads, routes every alias in both modes to a known alias at a valid level", () => {
		const routing = loadRouting({ WFC_MODEL_ROUTING: REAL });
		const aliases = Object.keys(routing.models);
		const levels = ["low", "medium", "high", "xhigh", "max"];
		expect(aliases).toContain(routing.session);
		for (const [alias, level] of Object.entries(routing.modelSettings)) {
			expect(aliases).toContain(alias);
			expect(levels).toContain(level);
		}
		for (const mode of Object.values(routing.modes)) {
			expect(Object.keys(mode.route).sort()).toEqual([...aliases].sort());
			for (const row of Object.values(mode.route)) {
				expect(aliases).toContain(row.to);
				if (row.effort !== null) expect(levels).toContain(row.effort);
			}
		}
	});
});

describe("the concision reader's live class (#6229)", () => {
	it("runs at `high` by the real routing file's per-class row", () => {
		expect(loadRouting({ WFC_MODEL_ROUTING: REAL }).classes).toEqual(
			expect.objectContaining({ "concision-reader": "high" }),
		);
	});

	it("keys every per-class row by an agent type the plugin ships", () => {
		const agents = path.resolve(__dirname, "../../.claude/agents");
		for (const type of Object.keys(
			loadRouting({ WFC_MODEL_ROUTING: REAL }).classes,
		))
			expect(fs.existsSync(path.join(agents, `${type}.md`)), type).toBe(true);
	});

	it("is pinned to `haiku` by its shipped definition's frontmatter", () => {
		const text = fs.readFileSync(
			path.resolve(__dirname, "../../.claude/agents/concision-reader.md"),
			"utf8",
		);
		expect(frontmatterValue(text, "model")).toBe("haiku");
		expect(frontmatterValue(text, "effort")).toBeNull();
		expect(frontmatterValue(text, "tools")).toBeNull();
	});
});
