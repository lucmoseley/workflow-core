const LAUNCH_MARKS = ["gate", "releaseBump", "repair"] as const;

export type LaunchMarks = { [K in (typeof LAUNCH_MARKS)[number]]?: true };

export type LaunchMarkFlags = { [K in keyof LaunchMarks]?: boolean };

export const marksOf = (from: LaunchMarkFlags): LaunchMarks => {
	const marks: LaunchMarks = {};
	for (const m of LAUNCH_MARKS) if (from[m]) marks[m] = true;
	return marks;
};
