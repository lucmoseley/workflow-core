const PARENT_WAKE =
	"the completion notification wakes the session or, arriving mid-call, is folded into the next tool result (97%, workflow-core#845)";

const PARENT_WAIT =
	"A background-job session holds the turn (`rule:job-holds-turn`); others end the turn on a `waiting:` line saying for what."; // ruling:R8193-5

// measured: net −0.41 pt blocked at 15 s against 30 s, 6 – 12 Dec, workflow-core#7973
const SNAPSHOT_RUN_TIMEOUT_MS = 15_000;

const MOVED_RUN_WAIT =
	"`node scripts/in-flight-runs.js wait` in the foreground with `timeout: 600000`";

/** @param {number} ms */
const buildForegroundClause = (ms) =>
	`, in the foreground with the Bash tool's \`timeout: ${ms}\``;

const SUBAGENT_WAIT = `wait inside the turn — what you wait on in the foreground with \`timeout: 600000\`, a bg-run.sh job with \`scripts/bg-run.sh wait <name>\`, a test run moved past \`timeout: ${SNAPSHOT_RUN_TIMEOUT_MS}\` with ${MOVED_RUN_WAIT}, re-run on \`CEILING\` (it also waits on your parent's runs, which share your session id), or the blocked operation retried directly. You are a subagent: ending your turn ends your work for good, since nothing wakes you to resume it.`;

const WAIT_SLOT = "@WAIT@";

/** @param {string} template @param {string} wait */
const withWait = (template, wait) => template.replace(WAIT_SLOT, () => wait);

module.exports = {
	MOVED_RUN_WAIT,
	PARENT_WAIT,
	PARENT_WAKE,
	SNAPSHOT_RUN_TIMEOUT_MS,
	buildForegroundClause,
	SUBAGENT_WAIT,
	WAIT_SLOT,
	withWait,
};
