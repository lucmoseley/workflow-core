import path from "node:path";
import { COPIES_IF_HELD, HELPERS } from "./core-helpers.mts";

const COMMONJS_PROGRAM =
	/^(?!\.agents\/)(?!(?:.*\/)?fixtures\/)(?:scripts\/|(?:.*\/)?skills\/[^/]+\/scripts\/).*\.[cm]?js$/;

const CORE_SCRIPTS = new Set([...HELPERS, ...COPIES_IF_HELD]);

export const isJudgedAddedProgram = (rel: string): boolean =>
	COMMONJS_PROGRAM.test(rel) && !CORE_SCRIPTS.has(rel);

export const buildAddedProgramRefusal = (rel: string) =>
	`${rel} is a \`${path.extname(rel)}\` program or library this range adds. A new program or library is \`.mts\` (§N1); a test kit, fake or fixture module is \`.ts\`.`;
