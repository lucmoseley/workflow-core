// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { noop } from "./lib/noop.js";
import {
	declared,
	dir,
	FIVE_MONTHS_AGO,
	install,
	list,
	repo,
	stop,
	wrote,
} from "./lib/practice-guard-testkit.ts";

describe("the machine copy in an adopter that enables the plugin (#5394, #5410)", () => {
	let adopterHome: string;
	let machine: string;
	const pluginNote = () =>
		path.join(dir, "plugin", "docs", "practice", "llm-evaluation.md");
	const code = () => path.join(repo, "src", "a.js");
	const pluginOnly = `covered — docs/practice/llm-evaluation.md, ${FIVE_MONTHS_AGO}`;
	const nowhere =
		"covered — docs/practice/prose-editing-and-style.md, 2026-01-01";
	const settings = (file: string) => path.join(repo, ".claude", file);
	const userSettings = () => path.join(adopterHome, ".claude", "settings.json");
	const writeSettings = (
		file: string,
		value: unknown,
		extraKnownMarketplaces?: Record<string, unknown>,
	): undefined => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			typeof value === "string"
				? value
				: JSON.stringify({ enabledPlugins: value, extraKnownMarketplaces }),
		);
	};
	const buildPinned = (ref: string | undefined, name = "workflow-core") => ({
		[name]: {
			source: {
				source: "url",
				url: "https://github.com/lucmoseley/workflow-core.git",
				...(ref === undefined ? {} : { ref }),
			},
		},
	});
	const shipped = buildPinned("v3.0.0");
	const pluginOn = { "workflow-core@workflow-core": true };
	const pluginOff = { "workflow-core@workflow-core": false };
	interface Arranged {
		env?: NodeJS.ProcessEnv;
		cwd?: string;
	}
	const machineAlone = (
		line: string,
		{ stderr, ...arranged }: Arranged & { stderr?: RegExp } = {},
	) =>
		stop([wrote(code()), declared(line)], {
			script: machine,
			homeDir: adopterHome,
			stderr,
			...arranged,
		});
	const both = (line: string) => [
		stop([wrote(code()), declared(line)]),
		machineAlone(line),
	];

	beforeAll(() => {
		adopterHome = path.join(dir, "adopter-home");
		machine = install(
			path.join(adopterHome, ".claude", "hooks", "practice-guard.sh"),
		);
		fs.writeFileSync(
			path.join(adopterHome, ".claude", "practice-crafts.md"),
			`${list}\n`,
		);
		fs.mkdirSync(path.dirname(pluginNote()), { recursive: true });
		fs.writeFileSync(
			pluginNote(),
			`# craft\n\nResearched: ${FIVE_MONTHS_AGO}\n`,
		);
	});

	afterEach(() => {
		fs.rmSync(path.join(repo, ".claude"), { recursive: true, force: true });
		fs.rmSync(userSettings(), { force: true });
	});

	afterAll(() => {
		fs.rmSync(pluginNote(), { force: true });
	});

	it("neither copy refuses a note only the plugin holds", () => {
		writeSettings(settings("settings.json"), pluginOn, shipped);
		expect(both(pluginOnly)).toEqual([null, null]);
	});

	it("a note neither holds is refused once across the two copies", () => {
		writeSettings(settings("settings.json"), pluginOn, shipped);
		const [plugin, machineVerdict] = both(nowhere);
		expect(plugin).toContain("which does not exist");
		expect(plugin).toContain("else the plugin's copy");
		expect(machineVerdict).toBeNull();
	});

	it("the machine copy stands down whichever copy runs first", () => {
		writeSettings(settings("settings.json"), pluginOn, shipped);
		expect(machineAlone(nowhere)).toBeNull();
		expect(stop([wrote(code()), declared(nowhere)])).toContain(
			"which does not exist",
		);
	});

	it.each<[string, () => Arranged | undefined]>([
		[
			"the user settings enable it",
			() => {
				writeSettings(
					userSettings(),
					{ "workflow-core@other-marketplace": true },
					buildPinned("v3.0.0", "other-marketplace"),
				);
			},
		],
		[
			"the user settings under ~/.claude enable it, CLAUDE_CONFIG_DIR unset",
			() => {
				writeSettings(userSettings(), pluginOn, shipped);
				return { env: { CLAUDE_CONFIG_DIR: "" } };
			},
		],
		[
			"the local settings enable it over a project false",
			() => {
				writeSettings(settings("settings.json"), pluginOff, shipped);
				writeSettings(settings("settings.local.json"), pluginOn);
			},
		],
		[
			"a later release is pinned",
			() =>
				writeSettings(
					settings("settings.json"),
					pluginOn,
					buildPinned("v3.10.0"),
				),
		],
		[
			"the first release is pinned without its v",
			() =>
				writeSettings(
					settings("settings.json"),
					pluginOn,
					buildPinned("3.0.0"),
				),
		],
		[
			"the project pins the marketplace the user settings enable it from",
			() => {
				writeSettings(userSettings(), pluginOn);
				writeSettings(settings("settings.json"), {}, shipped);
			},
		],
		[
			"the local settings pin a shipping release over a project v2.3.0",
			() => {
				writeSettings(
					settings("settings.json"),
					pluginOn,
					buildPinned("v2.3.0"),
				);
				writeSettings(settings("settings.local.json"), {}, shipped);
			},
		],
		[
			"CLAUDE_PROJECT_DIR is unset and the payload's cwd enables it",
			() => {
				writeSettings(settings("settings.json"), pluginOn, shipped);
				return { env: { CLAUDE_PROJECT_DIR: "" } };
			},
		],
		[
			"CLAUDE_PROJECT_DIR is unset and the payload's cwd is a subdirectory of a project enabling it",
			() => {
				writeSettings(settings("settings.json"), pluginOn, shipped);
				const sub = path.join(repo, ".claude", "sub");
				fs.mkdirSync(sub, { recursive: true });
				return { env: { CLAUDE_PROJECT_DIR: "" }, cwd: sub };
			},
		],
		[
			"CLAUDE_PROJECT_DIR is unset and the payload's cwd, outside git, enables it",
			() => {
				const loose = path.join(dir, "loose-enabled");
				writeSettings(
					path.join(loose, ".claude", "settings.json"),
					pluginOn,
					shipped,
				);
				return { env: { CLAUDE_PROJECT_DIR: "" }, cwd: loose };
			},
		],
	])("stands down where %s", (_, arrange) => {
		expect(machineAlone(nowhere, arrange())).toBeNull();
	});

	it.each<[string, () => Arranged | undefined, RegExp | undefined]>([
		["no settings enable it", noop, undefined],
		...(
			[
				["v2.3.0, a release before the guard", "v2.3.0"],
				["a branch", "main"],
				["a sha", "e725a8ffa0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5"],
				["a pre-release of the first release", "v3.0.0-rc.1"],
				["no ref", undefined],
			] as const
		).map(([what, ref]): [string, () => Arranged | undefined, undefined] => [
			`the enabled plugin's marketplace pins ${what}`,
			() =>
				writeSettings(settings("settings.json"), pluginOn, buildPinned(ref)),
			undefined,
		]),
		[
			"a sha pins the commit over a v3.0.0 ref",
			() =>
				writeSettings(settings("settings.json"), pluginOn, {
					"workflow-core": {
						source: {
							...shipped["workflow-core"].source,
							sha: "e725a8ffa0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5",
						},
					},
				}),
			undefined,
		],
		[
			"no settings file declares the enabled plugin's marketplace",
			() =>
				writeSettings(
					settings("settings.json"),
					pluginOn,
					buildPinned("v3.0.0", "other-marketplace"),
				),
			undefined,
		],
		[
			"the local settings pin v2.3.0 over a project v3.0.0",
			() => {
				writeSettings(settings("settings.json"), pluginOn, shipped);
				writeSettings(
					settings("settings.local.json"),
					{},
					buildPinned("v2.3.0"),
				);
			},
			undefined,
		],
		[
			"the local settings set it false over a project true",
			() => {
				writeSettings(settings("settings.json"), pluginOn, shipped);
				writeSettings(settings("settings.local.json"), pluginOff);
			},
			undefined,
		],
		[
			"the project settings set it false over a user true",
			() => {
				writeSettings(userSettings(), pluginOn, shipped);
				writeSettings(settings("settings.json"), pluginOff);
			},
			undefined,
		],
		[
			"only another plugin is enabled",
			() =>
				writeSettings(
					settings("settings.json"),
					{ "other@workflow-core": true },
					shipped,
				),
			undefined,
		],
		[
			"the value is truthy but not true",
			() =>
				writeSettings(
					settings("settings.json"),
					{ "workflow-core@workflow-core": "yes" },
					shipped,
				),
			undefined,
		],
		[
			"the settings file is not JSON",
			() => writeSettings(settings("settings.json"), '{"enabledPlugins": {'),
			/^practice-guard: .*\/\.claude\/settings\.json is unreadable or not JSON, so it enables no plugin and pins no marketplace\n$/,
		],
		[
			"the settings file holds two JSON values",
			() =>
				writeSettings(
					settings("settings.json"),
					`${JSON.stringify({ enabledPlugins: pluginOn, extraKnownMarketplaces: shipped })}\n{}`,
				),
			undefined,
		],
		[
			"the tree written enables it but the session's project does not",
			() => {
				writeSettings(settings("settings.json"), pluginOn, shipped);
				return { env: { CLAUDE_PROJECT_DIR: path.join(dir, "loose") } };
			},
			undefined,
		],
	])(
		"judges where %s, refusing the plugin-only note it cannot see",
		(_, arrange, stderr) => {
			const reason = machineAlone(pluginOnly, { ...arrange(), stderr });
			expect(reason).toContain(
				"covered names docs/practice/llm-evaluation.md, which does not exist",
			);
			expect(reason).not.toContain("plugin's copy");
		},
	);

	it.each([
		["v2.3.0, a release before the guard", "v2.3.0"],
		["a branch", "main"],
		["a sha", "e725a8ffa0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5"],
		["no ref", undefined],
	] as const)("refuses once a session where the pin is %s", (_, ref) => {
		writeSettings(settings("settings.json"), pluginOn, buildPinned(ref));
		expect(machineAlone(nowhere)).toContain("which does not exist");
		expect(machineAlone(nowhere)).toBeNull();
	});
});
