// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Manifest } from "./guard-cores.js";
import type { Edge, EdgeKind, ReadOpts } from "./guard-reach.js";
import { parseEdges, walkReach, walkReachAll } from "./guard-reach.js";
import { keptSpawn } from "./kept-spawn.js";

const ROOT = path.join(__dirname, "..", "..");

const targets = (
	rel: string,
	text: string,
	kind: EdgeKind,
	opts: ReadOpts = {},
): string[] =>
	parseEdges(rel, text, { ...opts, kinds: [kind] }).map((e: Edge) => e.to);

const inTree = (...paths: string[]) => {
	const tree = new Set(paths);
	return (p: string) => tree.has(p);
};

describe("one text read more than once (#8310)", () => {
	const text =
		'const { a } = require("./a.js");\n// require("./dead.js")\nfs.readFileSync(path.join(__dirname, "d.json"));\n';

	it("resolves the same text against each reader's own directory", () => {
		expect(targets("scripts/x.js", text, "require")).toEqual(["scripts/a.js"]);
		expect(targets("scripts/lib/x.js", text, "require")).toEqual([
			"scripts/lib/a.js",
		]);
		expect(targets("scripts/x.js", text, "dirname-path")).toEqual([
			"scripts/d.json",
		]);
	});

	it("asks isFile afresh for the edges that depend on the tree", () => {
		const sourced = 'source "$here/lib/a.sh"\n';
		const inLib = inTree("scripts/hooks/lib/a.sh");
		const inScripts = inTree("scripts/lib/a.sh");
		const read = (isFile: (p: string) => boolean) =>
			targets("scripts/hooks/x.sh", sourced, "source", { isFile });
		expect(read(inLib)).toEqual(["scripts/hooks/lib/a.sh"]);
		expect(read(inScripts)).toEqual(["scripts/lib/a.sh"]);

		const ran = 'node "$root/scripts/a.js"\n';
		const run = (present: string) =>
			targets("scripts/x.sh", ran, "run", { isFile: inTree(present) });
		expect(run("scripts/scripts/a.js")).toEqual(["scripts/scripts/a.js"]);
		expect(run("scripts/a.js")).toEqual(["scripts/a.js"]);
	});
});

describe("source edges", () => {
	it("reads each spelling of the sourcing file's own directory", () => {
		expect(
			targets(
				"scripts/guard-x.sh",
				'source "$here/lib/a.sh"\nsource "$(dirname "$0")/lib/b.sh"\n',
				"source",
			),
		).toEqual(["scripts/lib/a.sh", "scripts/lib/b.sh"]);
		expect(
			targets(
				"scripts/lib/x.sh",
				`. "\${BASH_SOURCE[0]%/*}/c.sh"\nsource "$(dirname "\${BASH_SOURCE[0]}")/d.sh"\n`,
				"source",
			),
		).toEqual(["scripts/lib/c.sh", "scripts/lib/d.sh"]);
	});

	it("resolves the real libs' own lib-to-lib spellings (mantahostels#2488)", () => {
		const real = (rel: string) =>
			targets(rel, fs.readFileSync(path.join(ROOT, rel), "utf8"), "source");
		expect(real("scripts/lib/guard-log.sh")).toEqual([
			"scripts/lib/guard-root.sh",
			"scripts/lib/config-dir.sh",
		]);
		expect(real("scripts/lib/review-standards.sh")).toEqual([
			"scripts/lib/guard-root.sh",
			"scripts/lib/script-path.sh",
			"scripts/lib/guard-log.sh",
		]);
	});

	it("reads a root-relative spelling from .husky/ against the root where the sibling is nowhere (#4456)", () => {
		const isFile = inTree("scripts/lib/gate.sh");
		expect(
			targets(
				".husky/pre-commit",
				`. "$root/scripts/lib/gate.sh"\n. "\${ROOT:-.}"/scripts/lib/gate.sh\n`,
				"source",
				{ isFile },
			),
		).toEqual(["scripts/lib/gate.sh"]);
		expect(
			targets(".husky/pre-commit", '. "$here/lib/gate.sh"\n', "source", {
				isFile,
			}),
		).toEqual(["scripts/lib/gate.sh"]);
	});

	it("prefers the sibling where both readings are in the tree", () => {
		expect(
			targets(".husky/pre-commit", '. "$here/lib/gate.sh"\n', "source", {
				isFile: inTree(".husky/lib/gate.sh", "scripts/lib/gate.sh"),
			}),
		).toEqual([".husky/lib/gate.sh"]);
	});

	it("reads a source after a command separator", () => {
		expect(
			targets(
				"scripts/guard-x.sh",
				'[ -f x ] && source "$here/lib/a.sh"\n',
				"source",
			),
		).toEqual(["scripts/lib/a.sh"]);
	});

	it("skips a commented line, a shellcheck directive and a path it cannot settle", () => {
		expect(
			targets(
				"scripts/guard-x.sh",
				[
					'# source "$here/lib/dead.sh"',
					"# shellcheck source=lib/rule-text.sh",
					'source "$lib"',
					"source /etc/profile.sh",
					'source "$here/../../out.sh"',
				].join("\n"),
				"source",
			),
		).toEqual([]);
	});

	it("reads a source line once", () => {
		expect(
			targets(
				"scripts/guard-x.sh",
				'source "$here/lib/a.sh"\nsource "$here/lib/a.sh"\n',
				"source",
			),
		).toEqual(["scripts/lib/a.sh"]);
	});
});

// measured under 50 ms read linearly, #3383
const LINEAR_READ_TIMEOUT_MS = 10_000;

describe("a long line of heads that reach nothing", () => {
	it.each([
		["source", "source ".repeat(80_000)],
		["source", ". $".repeat(80_000)],
		["require", 'require("./'.repeat(60_000)],
		["require", '{ = require("./a")'.repeat(30_000)],
	])("reads %s edges in linear time", (kind, text) => {
		const r = keptSpawn("timeout").spawnSync(
			process.execPath,
			[
				"-e",
				`const { parseEdges } = require(${JSON.stringify(require.resolve("./guard-reach.js"))}); parseEdges("scripts/x.sh", require("node:fs").readFileSync(0, "utf8"), { kinds: [process.argv[1]] });`,
				kind,
			],
			{ input: text, timeout: LINEAR_READ_TIMEOUT_MS },
		);
		expect(r.signal).toBeNull();
		expect(r.status).toBe(0);
	});
});

describe("require edges", () => {
	it("reads both spellings, adding .js to the extensionless one (#3795)", () => {
		expect(
			targets(
				"scripts/guard-x.js",
				'require("./lib/a.js");\nrequire("./lib/b");\nrequire(\'../c\');\n',
				"require",
			),
		).toEqual(["scripts/lib/a.js", "scripts/lib/b.js", "c.js"]);
	});

	it("keeps an extension other than .js as spelt", () => {
		expect(
			targets("scripts/x.js", 'require("./lib/data.json");\n', "require"),
		).toEqual(["scripts/lib/data.json"]);
	});

	it("skips a require on a // line or a block comment's line, and reads a second on one line", () => {
		expect(
			targets(
				"scripts/lib/store.js",
				[
					'const a = require("./a.js"), b = require("./b.js");',
					'// const old = require("./old.js");',
					' * require("./doc.js")',
					'/* require("./doc2.js") */',
				].join("\n"),
				"require",
			),
		).toEqual(["scripts/lib/a.js", "scripts/lib/b.js"]);
	});

	it("names what a destructuring require binds", () => {
		const edges = parseEdges(
			"scripts/guard-x.js",
			'const { decide, other: alias } = require("./lib/core");\nconst whole = require("./lib/kit.js");\n',
			{ kinds: ["require"] },
		);
		expect(edges).toEqual([
			{
				kind: "require",
				to: "scripts/lib/core.js",
				bindings: ["decide", "other", "alias"],
			},
			{ kind: "require", to: "scripts/lib/kit.js" },
		]);
	});
});

describe("import edges", () => {
	it("reads a named, default, namespace, side-effect and re-export import, and names what each binds", () => {
		const edges = parseEdges(
			"scripts/lib/x.mts",
			[
				'import { a, b as c } from "./a.js";',
				'import whole from "./kit.mts";',
				'import * as ns from "../ns.js";',
				'import "./side.js";',
				"export { d } from './d';",
				"import {",
				"\te,",
				"\ttype F,",
				'} from "./multi.js";',
			].join("\n"),
			{ kinds: ["import"] },
		);
		expect(edges).toEqual([
			{ kind: "import", to: "scripts/lib/a.js", bindings: ["a", "b", "c"] },
			{ kind: "import", to: "scripts/lib/kit.mts", bindings: ["whole"] },
			{ kind: "import", to: "scripts/ns.js", bindings: ["ns"] },
			{ kind: "import", to: "scripts/lib/side.js" },
			{ kind: "import", to: "scripts/lib/d.js", bindings: ["d"] },
			{ kind: "import", to: "scripts/lib/multi.js", bindings: ["e", "F"] },
		]);
	});

	it("skips a type-only import, a package and a commented line", () => {
		expect(
			targets(
				"scripts/lib/x.mts",
				[
					'import type { T } from "./types.js";',
					'import fs from "node:fs";',
					'// import { old } from "./old.js";',
					"const s = \"import x from './str.js'\";",
					'export default "./default.js";',
				].join("\n"),
				"import",
			),
		).toEqual([]);
	});
});

describe("run edges", () => {
	const guard = (body: string, opts = {}) =>
		targets(
			"scripts/guard-x.sh",
			`#!/bin/bash\nhere="$(dirname "$0")"\n${body}\n`,
			"run",
			opts,
		);

	it("reads a self-relative run, and none spelt from a bare path (mantahostels#358)", () => {
		expect(
			guard(
				'timeout 5 node "$here/session-arbiter.js" check\necho "Use: node scripts/issue-body.js append"',
			),
		).toEqual(["scripts/session-arbiter.js"]);
	});

	it("skips a run commented out either way", () => {
		expect(
			guard(
				'# node "$here/legacy.js" check\n// const c = "node $here/legacy2.js";',
			),
		).toEqual([]);
	});

	it("reads a run whose expansion names the root against the root, a scripts/ tail only", () => {
		expect(
			guard('node "$root/scripts/session-arbiter.js" check', {
				isFile: inTree("scripts/session-arbiter.js"),
			}),
		).toEqual(["scripts/session-arbiter.js"]);
		expect(
			guard('node "$root/other/x.js"', { isFile: inTree("other/x.js") }),
		).toEqual(["scripts/other/x.js"]);
	});

	it("reads a run through a variable the file assigns (#2487), in a substitution too", () => {
		expect(
			guard(
				'arbiter="$here/session-arbiter.js"  # the judge\nout="$(printf x | node "$arbiter" check)"',
			),
		).toEqual(["scripts/session-arbiter.js"]);
	});

	it("reads every program a variable assigned twice names", () => {
		expect(
			guard(
				'script="$here/a.js"\nnode "$script" check\nscript="$here/b.js"\nnode "$script"',
			),
		).toEqual(["scripts/a.js", "scripts/b.js"]);
	});

	it("skips a variable's path that node never runs", () => {
		expect(guard('hint="$here/issue-body.js"\necho "Use: $hint"')).toEqual([]);
	});

	it("reads a .sh run by bash or sh, directly and through a variable (#4730)", () => {
		expect(
			guard(
				[
					`scanner="\${WFC_PLUGIN_ROOT:-$here/..}/scripts/closes.sh"`,
					'bash "$scanner" "$1" commit-msg',
					'sh "$here/trailer.sh"',
				].join("\n"),
				{ isFile: inTree("scripts/closes.sh") },
			),
		).toEqual(["scripts/trailer.sh", "scripts/closes.sh"]);
	});

	it("skips a .sh path that no runner runs", () => {
		expect(guard('lib="$here/lib/x.sh"\n. "$lib"')).toEqual([]);
	});

	it("reads a run beneath a variable holding a directory, braced or quoted (#4890)", () => {
		expect(
			guard(
				[
					'lib="$(cd "$here" && pwd)/lib"',
					'sh "$lib/serialised.sh" x',
					`node "\${lib}/a.js"`,
					'bash "$lib"/b.sh',
				].join("\n"),
			),
		).toEqual([
			"scripts/lib/serialised.sh",
			"scripts/lib/a.js",
			"scripts/lib/b.sh",
		]);
	});

	it("reads a run beneath a directory variable climbing out of its own directory", () => {
		expect(
			targets(
				"scripts/lib/g.sh",
				'here="$(dirname "$0")"\nroot="$here/../.."\nlib="$here/../hooks"\nsh "$lib/x.sh"\nnode "$root/scripts/y.js"',
				"run",
			),
		).toEqual(["scripts/hooks/x.sh", "scripts/y.js"]);
	});

	it("reads a run through a variable whose program path climbs out of its own directory", () => {
		expect(
			targets(
				"scripts/lib/g.sh",
				'here="$(dirname "$0")"\nprog="$here/../hooks/x.js"\nnode "$prog"',
				"run",
			),
		).toEqual(["scripts/hooks/x.js"]);
	});

	it("reads a run through a variable stripping its directory's last segment (#5000)", () => {
		expect(
			targets(
				"scripts/lib/code-signal.sh",
				[
					`_cs_dir="\${BASH_SOURCE[0]%/*}"`,
					'_cs_dir="$(cd "$_cs_dir" 2>/dev/null && pwd)"',
					`CS_ARBITER="\${_cs_dir%/*}/session-arbiter.js"`,
					'hooks="$_cs_dir/hooks"',
					`node "\${hooks%/*}/x.js"`,
					'node "$CS_ARBITER" own-paths',
				].join("\n"),
				"run",
				{ isFile: inTree("scripts/session-arbiter.js") },
			),
		).toEqual(["scripts/lib/x.js", "scripts/session-arbiter.js"]);
	});

	it("reads a run beneath a directory variable built off one assigned before it", () => {
		expect(
			guard(`a="$here/lib"\nb="$a/sub"\nsh "$b/x.sh"\nnode "\${b%/*}/y.js"`),
		).toEqual(["scripts/lib/sub/x.sh", "scripts/lib/y.js"]);
	});

	it("reads a run off the file's own path stripped as its directory", () => {
		expect(
			guard(`p="\${BASH_SOURCE[0]%/*}/a.js"\nnode "$p"\nnode "\${0%/*}/b.js"`),
		).toEqual(["scripts/b.js", "scripts/a.js"]);
	});

	it("reads a run through a variable assigned no directory off its own tail", () => {
		expect(guard('tmp="$(mktemp -d)"\nbash "$tmp/inj.sh"')).toEqual([
			"scripts/inj.sh",
		]);
	});
});

describe("launch edges (#4567)", () => {
	const launches = (body: string, ...tree: string[]) =>
		targets(
			"scripts/zz/run.sh",
			`here="$(dirname "$0")"\n${body}\n`,
			"launch",
			{
				isFile: inTree(...tree),
			},
		);

	it("reads the spellings run declines: bash, sh, exec, command position, a .sh target and a root-relative path", () => {
		expect(
			launches(
				[
					"bash scripts/zz/a.sh",
					'sh "$here/b.sh"',
					'exec node "$here/c.js"',
					'"$here/d.sh" --flag',
					"node scripts/zz/e.js",
				].join("\n"),
				"scripts/zz/a.sh",
				"scripts/zz/b.sh",
				"scripts/zz/c.js",
				"scripts/zz/d.sh",
				"scripts/zz/e.js",
			),
		).toEqual([
			"scripts/zz/a.sh",
			"scripts/zz/b.sh",
			"scripts/zz/c.js",
			"scripts/zz/d.sh",
			"scripts/zz/e.js",
		]);
	});

	it("reads a defaulted expansion, a dirname prefix and a run inside a quoted substitution", () => {
		expect(
			launches(
				[
					`node "\${PLUGIN_ROOT:-.}/scripts/zz/fmt.js"`,
					'node "$(dirname "$0")/auth.js"',
					`out="$(printf '%s' "$x" | node "$here/piped.js" --json)"`,
				].join("\n"),
				"scripts/zz/fmt.js",
				"scripts/zz/auth.js",
				"scripts/zz/piped.js",
			),
		).toEqual([
			"scripts/zz/auth.js",
			"scripts/zz/fmt.js",
			"scripts/zz/piped.js",
		]);
	});

	it("reads a launch of an .mts program (#6266)", () => {
		expect(
			launches(
				'node "$here/f.mts"\nnode scripts/zz/g.mts --json',
				"scripts/zz/f.mts",
				"scripts/zz/g.mts",
			),
		).toEqual(["scripts/zz/f.mts", "scripts/zz/g.mts"]);
	});

	it("resolves a prefixed path against its own directory first, a bare one against the root only", () => {
		expect(
			launches(
				'node "$here/x.js"\nnode y.js',
				"scripts/zz/x.js",
				"x.js",
				"scripts/zz/y.js",
			),
		).toEqual(["scripts/zz/x.js"]);
	});

	it("is no edge to a path outside the tree, to the file itself, or in a comment or heredoc", () => {
		expect(
			launches(
				[
					'node "$here/missing.js"',
					'bash "$here/run.sh"',
					'# node "$here/commented.js"',
					"cat <<EOF",
					'node "$here/heredoc.js"',
					"EOF",
				].join("\n"),
				"scripts/zz/run.sh",
				"scripts/zz/commented.js",
				"scripts/zz/heredoc.js",
			),
		).toEqual([]);
	});
});

describe("manifest-core and host edges", () => {
	const manifest: Manifest = {
		PreToolUse: [
			{
				name: "a",
				core: "guard-a-core.js",
				tools: "Bash",
				failure: "closed",
				host: "guard-a-host.js",
			},
			{ name: "b", core: "guard-b-core.js", tools: "Bash", failure: "closed" },
			{
				name: "c",
				core: "guard-c-core.mts",
				tools: "Bash",
				failure: "closed",
				host: "guard-c-host.mts",
			},
		],
	};

	it("gives the dispatch kit its manifest and every core and host it binds", () => {
		expect(
			targets("scripts/lib/guard-dispatch.js", "", "manifest-core", {
				manifest: () => manifest,
			}),
		).toEqual([
			"scripts/lib/guard-cores.json",
			"scripts/lib/guard-a-core.js",
			"scripts/lib/guard-a-host.js",
			"scripts/lib/guard-b-core.js",
			"scripts/lib/guard-c-core.mts",
			"scripts/lib/guard-c-host.mts",
		]);
	});

	it("gives a core the host its row binds, and reads no manifest where none is wanted", () => {
		expect(
			targets("scripts/lib/guard-a-core.js", "", "host", {
				manifest: () => manifest,
			}),
		).toEqual(["scripts/lib/guard-a-host.js"]);
		expect(
			targets("scripts/lib/guard-c-core.mts", "", "host", {
				manifest: () => manifest,
			}),
		).toEqual(["scripts/lib/guard-c-host.mts"]);
		expect(
			targets("scripts/lib/guard-b-core.js", "", "host", {
				manifest: () => manifest,
			}),
		).toEqual([]);
		const unasked = () => {
			throw new Error("manifest read");
		};
		expect(
			targets("scripts/guard-x.js", "", "manifest-core", { manifest: unasked }),
		).toEqual([]);
		expect(
			targets("scripts/guard-x.js", "", "require", { manifest: unasked }),
		).toEqual([]);
	});
});

describe("rule-file edges", () => {
	it("reads each emission's rule file, readRuleParagraph's included (#4033)", () => {
		expect(
			targets(
				"scripts/guard-x.js",
				'readRuleText("alpha");\nreadRuleParagraph("founder-handover", HEAD);\nconst d = { injectRules: ["gamma"] };\n',
				"rule-file",
			),
		).toEqual([
			"docs/agents/rules/alpha.txt",
			"docs/agents/rules/founder-handover.txt",
			"docs/agents/rules/gamma.txt",
		]);
		expect(
			targets("scripts/guard-x.sh", 'msg="$(rule_text beta)"\n', "rule-file"),
		).toEqual(["docs/agents/rules/beta.txt"]);
	});
});

describe("dirname-path edges (#6488)", () => {
	it("reads each path a module builds from __dirname and literals alone", () => {
		expect(
			targets(
				"scripts/lib/x-host.js",
				'const A = path.join(__dirname, "..", "x-arbiter.js");\nconst B = path.resolve(__dirname, \'x-store.js\');\nconst C = path.join(\n\t__dirname,\n\t"x-data.json",\n);\nconst D = path.join(__dirname, name);\nconst E = path.join(__dirname, "x-dir", name);\n',
				"dirname-path",
			),
		).toEqual([
			"scripts/lib/x-data.json",
			"scripts/lib/x-store.js",
			"scripts/x-arbiter.js",
		]);
	});

	it("drops a path that climbs out of the tree", () => {
		expect(
			targets(
				"scripts/lib/x.js",
				'path.join(__dirname, "..", "..", "..", "up.js");\n',
				"dirname-path",
			),
		).toEqual([]);
	});
});

describe("root-file edges (#7479)", () => {
	it("reads each file a module joins onto a root from literals alone, nested ones included (#7592)", () => {
		expect(
			targets(
				"scripts/lib/x.js",
				'path.join(root, "package.json");\npath.resolve(ctx.root, "tsconfig.json");\npath.join(pluginRoot, ".claude-plugin", "plugin.json");\npath.join(root, "docs/doc-map.md");\npath.join(root, name);\npath.join(rootDir, "ruff.toml");\npath.join(dir, "x.json");\npath.join(REPO_ROOT, "biome.json");\n',
				"root-file",
			),
		).toEqual([
			".claude-plugin/plugin.json",
			"biome.json",
			"docs/doc-map.md",
			"package.json",
			"tsconfig.json",
		]);
	});

	it("reads a literal joined onto process.cwd(), or handed to readAt with a root or to a tree's read (#7592)", () => {
		expect(
			targets(
				"scripts/lib/x.js",
				'path.join(process.cwd(), "package.json");\nreadAt(root, ".claude", "settings.json");\nreadAt(snap, "x.json");\ntree().read("pyproject.toml");\nview.read(name);\n',
				"root-file",
			),
		).toEqual([".claude/settings.json", "package.json", "pyproject.toml"]);
	});

	it("drops a root-relative literal that climbs out of the tree (#7592)", () => {
		expect(
			targets(
				"scripts/lib/x.js",
				'path.join(root, "..", "up.json");\ntree().read("../up.json");\n',
				"root-file",
			),
		).toEqual([]);
	});

	it("reads a constant's root-relative path where it is declared: a *_REL literal or literal join, or any constant holding a slashed path (#7883)", () => {
		expect(
			targets(
				"scripts/lib/x.mts",
				'export const REGISTER_REL = ".claude/fixture/register.jsonl";\nconst QUOTE_REL = \'docs/single.md\';\nconst QUOTED_PATH = \'docs/single.json\';\nconst NEEDLES_REL = path.join("scripts", "needles.json");\nconst TMP_REL = path.posix.join(".claude", "tmp");\nconst HOLD_REL = DIR + "/hold.txt";\nconst ANCHORS = "docs/anchors.json";\nconst BARE = "x.json";\nconst FORM = "R<ticket>-<k> or R<n>";\nconst lower = "docs/y.md";\nconst UP_REL = "../up.json";\n',
				"root-file",
			),
		).toEqual([
			".claude/fixture/register.jsonl",
			".claude/tmp",
			"docs/anchors.json",
			"docs/single.json",
			"docs/single.md",
			"scripts/needles.json",
		]);
	});

	it("takes any root-named identifier for the tree's root, over-reaching rather than missing a read", () => {
		expect(
			targets(
				"scripts/lib/x.js",
				'path.join(pluginRoot, "package.json");\n',
				"root-file",
			),
		).toEqual(["package.json"]);
	});
});

describe("walkReach", () => {
	const files: Record<string, string> = {
		"scripts/guard.js": 'require("./lib/a");\nrequire("./lib/b.js");\n',
		"scripts/lib/a.js": 'require("./b.js");\nrequire("./c.js");\n',
		"scripts/lib/b.js": 'require("./a");\n',
		"scripts/lib/c.js": 'require("./gone.js");\nrequire("../../outside.js");\n',
	};
	const reader = (calls: string[][]) => (paths: string[]) => {
		calls.push(paths);
		return paths.map((p) => files[p] ?? null);
	};

	it("reaches each file once, level by level, through a cycle", () => {
		const calls: string[][] = [];
		const reached = walkReach(["scripts/guard.js"], reader(calls), {
			follow: ["require"],
		});
		expect([...reached.keys()]).toEqual([
			"scripts/guard.js",
			"scripts/lib/a.js",
			"scripts/lib/b.js",
			"scripts/lib/c.js",
			"scripts/lib/gone.js",
			"outside.js",
		]);
		expect(calls).toEqual([
			["scripts/guard.js"],
			["scripts/lib/a.js", "scripts/lib/b.js"],
			["scripts/lib/c.js"],
			["scripts/lib/gone.js", "outside.js"],
		]);
		expect(reached.get("scripts/lib/gone.js")).toBeNull();
	});

	it("walks only the edges its policy keeps and the kinds it follows", () => {
		const reached = walkReach(["scripts/guard.js"], reader([]), {
			follow: ["require"],
			keep: (e: Edge) =>
				e.to.startsWith("scripts/lib/") && !e.to.includes("c."),
		});
		expect([...reached.keys()]).toEqual([
			"scripts/guard.js",
			"scripts/lib/a.js",
			"scripts/lib/b.js",
		]);
		expect([
			...walkReach(["scripts/guard.js"], reader([]), {
				follow: ["source"],
			}).keys(),
		]).toEqual(["scripts/guard.js"]);
	});

	it("resolves each file's edges against the tree and manifest it is given", () => {
		const reached = walkReach(
			["scripts/lib/guard-dispatch.js"],
			(paths: string[]) => paths.map(() => ""),
			{
				follow: ["manifest-core"],
				read: {
					manifest: () => ({
						PreToolUse: [
							{
								name: "a",
								core: "guard-a-core.js",
								tools: "Bash",
								failure: "closed",
							},
						],
					}),
				},
			},
		);
		expect([...reached.keys()]).toEqual([
			"scripts/lib/guard-dispatch.js",
			"scripts/lib/guard-cores.json",
			"scripts/lib/guard-a-core.js",
		]);
	});

	it("reads each level of several walks in one batch (#3411)", () => {
		const batches: string[][][] = [];
		const reached = walkReachAll(
			[["scripts/guard.js"], ["scripts/lib/c.js"]],
			(levels: string[][]) => {
				batches.push(levels);
				return levels.map((paths) => paths.map((p) => files[p] ?? null));
			},
			{ follow: ["require"] },
		);
		expect(batches[0]).toEqual([["scripts/guard.js"], ["scripts/lib/c.js"]]);
		expect(batches).toHaveLength(4);
		expect([...reached[1].keys()]).toEqual([
			"scripts/lib/c.js",
			"scripts/lib/gone.js",
			"outside.js",
		]);
	});

	it("throws on a short answer rather than reading it as an absent file (#8092)", () => {
		expect(() =>
			walkReachAll([["scripts/guard.js"]], () => [[]], { follow: ["require"] }),
		).toThrow("no answer for scripts/guard.js at 0");
	});
});
