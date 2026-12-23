// Prints the hook payload of a Bash call whose command is a long `bash -c`: node trial/payload.mjs <bytes>
const unit = "x -c y ";
const command = `bash -c "${unit.repeat(Math.floor(Number(process.argv[2]) / unit.length))}; gh issue edit 5 --body x"`;
process.stdout.write(
	JSON.stringify({
		session_id: "trial",
		hook_event_name: "PreToolUse",
		tool_name: "Bash",
		tool_input: { command },
		cwd: process.cwd(),
		transcript_path: "/dev/null",
	}),
);
