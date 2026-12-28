// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { devDependencies } from "../../package.json";
import { writeNpmFake } from "./npm-bin-fake.ts";

const REGISTRY = "https://registry.npmjs.org/";
const DEAD = "http://127.0.0.1:9/";
const FLAGS = [
	"install",
	"--prefix=.",
	"--ignore-scripts",
	"--no-audit",
	"--no-fund",
	"--package-lock",
];
const YAML = `js-yaml@${devDependencies["js-yaml"]}`;
const SAVE = ["--save-dev", "--save-exact", YAML];
const CLASH = { dependencies: { react: "18.2.0", "react-dom": "17.0.2" } };

const CASES: {
	what: string;
	manifest: object | null;
	args: string[];
	registry: string;
	failure: string | null;
}[] = [
	{
		what: "a package added where only a parent folder holds a manifest",
		manifest: null,
		args: SAVE,
		registry: REGISTRY,
		failure: null,
	},
	{
		what: "a package added beside one already declared",
		manifest: { dependencies: { "left-pad": "1.3.0" } },
		args: SAVE,
		registry: REGISTRY,
		failure: null,
	},
	{
		what: "a declared package with no lockfile",
		manifest: { devDependencies: { "js-yaml": devDependencies["js-yaml"] } },
		args: [],
		registry: REGISTRY,
		failure: null,
	},
	{
		what: "an unreachable registry",
		manifest: null,
		args: SAVE,
		registry: DEAD,
		failure: "ECONNREFUSED",
	},
	{
		what: "dependencies that cannot resolve",
		manifest: CLASH,
		args: SAVE,
		registry: REGISTRY,
		failure: "ERESOLVE",
	},
];

const PARENT = '{"name":"parent"}\n';

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "npm-bin-"));
	fs.writeFileSync(path.join(dir, "package.json"), PARENT);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const readJson = (file: string) =>
	fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;

const pickDeps = (o: Record<string, unknown> | null | undefined) =>
	o && { dependencies: o.dependencies, devDependencies: o.devDependencies };

function readInstall(bin: string, c: (typeof CASES)[number], name: string) {
	const tree = path.join(dir, name);
	fs.mkdirSync(tree);
	if (c.manifest)
		fs.writeFileSync(
			path.join(tree, "package.json"),
			JSON.stringify(c.manifest),
		);
	const r = spawnSync(bin, [...FLAGS, ...c.args], {
		cwd: tree,
		encoding: "utf8",
		env: {
			...process.env,
			npm_config_registry: c.registry,
			npm_config_fetch_retries: "0",
		},
	});
	const manifest = readJson(path.join(tree, "package.json"));
	const declared = {
		...manifest?.dependencies,
		...manifest?.devDependencies,
	};
	return {
		status: r.status,
		unresolvable: r.stderr.includes("npm error code ERESOLVE"),
		manifest: pickDeps(manifest),
		locked: pickDeps(
			readJson(path.join(tree, "package-lock.json"))?.packages[""],
		),
		installed: Object.keys(declared).filter((d) =>
			fs.existsSync(path.join(tree, "node_modules", d)),
		),
		parent: fs.readFileSync(path.join(dir, "package.json"), "utf8"),
	};
}

let probe: { reached: boolean } | undefined;
const reachesRegistry = () =>
	spawnSync(
		"curl",
		["-fsS", "-o", "/dev/null", "--max-time", "8", `${REGISTRY}-/ping`],
		{ stdio: "ignore" },
	).status === 0;

describe("npm install, as the fake and the real npm answer it", () => {
	it.for(CASES)(
		"$what",
		// guess: an 8 s probe, then npm's own fetches, #8650
		{ timeout: 60_000 },
		(c, ctx) => {
			if (c.registry === REGISTRY) {
				probe ??= { reached: reachesRegistry() };
				if (!probe.reached)
					return ctx.skip(`the npm registry is unreachable: ${REGISTRY}`);
			}
			const packages = path.join(dir, "packages");
			for (const name of ["js-yaml", "left-pad"])
				fs.mkdirSync(path.join(packages, "node_modules", name), {
					recursive: true,
				});
			const failure = path.join(dir, "failure");
			if (c.failure) fs.writeFileSync(failure, c.failure);
			const fake = writeNpmFake(path.join(dir, "npm"), {
				packages,
				calls: path.join(dir, "calls"),
				failure,
			});
			const real = readInstall("npm", c, "real");
			expect(real.status === 0).toBe(c.failure === null);
			expect(real.parent).toBe(PARENT);
			expect(readInstall(fake, c, "fake")).toEqual(real);
		},
	);
});
