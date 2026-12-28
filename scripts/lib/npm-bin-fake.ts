import fs from "node:fs";

export interface NpmFake {
	packages: string;
	calls: string;
	failure: string;
}

const buildScript = (o: NpmFake) => `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const o = ${JSON.stringify(o)};
const args = process.argv.slice(2);
fs.appendFileSync(o.calls, JSON.stringify(args) + "\\n");
if (fs.existsSync(o.failure)) {
	console.error("npm error code " + fs.readFileSync(o.failure, "utf8"));
	process.exit(1);
}
const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {});
const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\\n");
const manifest = read("package.json");
const specs = args.slice(1).filter((a) => !a.startsWith("--"));
for (const spec of specs) {
	const at = spec.lastIndexOf("@");
	manifest.devDependencies = { ...manifest.devDependencies, [spec.slice(0, at)]: spec.slice(at + 1) };
}
if (specs.length > 0) write("package.json", manifest);
const { dependencies, devDependencies } = manifest;
write("package-lock.json", { lockfileVersion: 3, packages: { "": { dependencies, devDependencies } } });
for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
	const at = path.join("node_modules", name);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.rmSync(at, { recursive: true, force: true });
	fs.symlinkSync(path.join(o.packages, at), at, "dir");
}
`;

export function writeNpmFake(file: string, o: NpmFake): string {
	fs.writeFileSync(file, buildScript(o), { mode: 0o755 });
	return file;
}
