const LAUNCH_MARKS = ["gate", "releaseBump", "repair"] as const;

export type LaunchMarks = { [K in (typeof LAUNCH_MARKS)[number]]?: true };

export type LaunchMarkFlags = { [K in keyof LaunchMarks]?: boolean };

export const marksOf = (from: LaunchMarkFlags): LaunchMarks =>
	Object.fromEntries(LAUNCH_MARKS.flatMap((m) => (from[m] ? [[m, true]] : [])));
