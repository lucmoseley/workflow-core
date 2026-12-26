const { watchCalls } = require("./watch-calls.js");

const { KILL_SCRIPT = "", KILL_AFTER = "" } = process.env;

if (KILL_AFTER)
	watchCalls(KILL_SCRIPT, (call) => {
		if (call.includes(KILL_AFTER)) process.kill(process.pid, "SIGKILL");
	});
