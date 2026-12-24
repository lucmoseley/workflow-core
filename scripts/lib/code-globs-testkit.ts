import { spawnSync } from "node:child_process";
import path from "node:path";

const CODE_SIGNAL = path.join(__dirname, "code-signal.sh");

export const loadCodeGlobs = (before = ":") => {
	const r = spawnSync(
		"bash",
		[
			"-c",
			`source "$1" || exit 9
${before}
load_code_globs
loaded=$?
printf '%s\\n' "\${CODE[@]}"
exit "$loaded"`,
			"globs",
			CODE_SIGNAL,
		],
		{ encoding: "utf8" },
	);
	return { status: r.status, globs: r.stdout.split("\n").filter(Boolean) };
};
