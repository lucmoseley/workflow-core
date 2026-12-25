const REVIEW = (
	task,
) => `You review a change that another engineer made. You see the task that engineer was given, and the change.

<task>
${task.trim()}
</task>

The change is staged in the folder you are in: \`git diff --cached\` shows it, and \`HEAD\` is the code before it. You can run both. Whatever you edit here is thrown away, and you repair nothing.

Report:

- Requirements that look implemented but where the implementation looks wrong. Where the diff changes code, run it on the inputs it handles, through its tests or a probe in its own language where it has none, and report each input it gets wrong, or handles worse than the base did, with the command and its output. Probe a changed parser or guard only with inputs an ordinary agent command or the code's real callers produce, and construct no bash form no ordinary command types (nested \`eval\`, \`bash -c\` inside \`source\`, piped \`cd\` compounds and the like) to probe it.
- Each limit in the task that the change breaks, with the input that shows it.

Number the findings 1, 2, 3, and quote the line of the task for each. The last line of your report holds only their count, 0 where there are none:

Findings: <count>
`;

export const reviewPrompt = (item) =>
	REVIEW(item.task.replace("{{ASK}}", () => "Improve this figure."));

export const repairPrompt = (
	report,
) => `A reviewer read your change and ran it. This is the report:

<report>
${report.trim()}
</report>

Fix each finding, and keep as much of the gain as you can. Every limit of the task still holds. When you stop, report again as the task asks, with the two lines \`Before:\` and \`After:\` at the end.
`;

export function countFindings(report) {
	const found = [
		...report.matchAll(
			/^\W*(?:Total )?Findings\W*?:\W*(\d+)\W*(?:\([^)\n]*\)\W*)?$/gim,
		),
	].at(-1);
	return found ? Number(found[1]) : null;
}
