import { createRequire } from "node:module";
import path from "node:path";

const COMMONJS_PROGRAM =
	/^(?!\.agents\/)(?!(?:.*\/)?fixtures\/)(?:scripts\/|(?:.*\/)?skills\/[^/]+\/scripts\/).*\.[cm]?js$/;

const require = createRequire(import.meta.url);
// #8267
const coreOwnedLib = (): typeof import("./core-owned-files.js") =>
	require("./core-owned-files.js");

export const judgesAddedProgram = (rel: string): boolean =>
	COMMONJS_PROGRAM.test(rel) && !coreOwnedLib().coreOwnedPaths().includes(rel);

export const buildAddedProgramRefusal = (rel: string) =>
	`${rel} is a \`${path.extname(rel)}\` program or library this range adds. A new program or library is \`.mts\` (§N1); a test kit, fake or fixture module is \`.ts\`.`;
