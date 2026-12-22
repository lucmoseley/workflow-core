import { CLEARED, STILL_FAILING } from "./suite-output.js";

const buildFileList = (files: readonly string[]) =>
	files.length > 0 ? files.join(", ") : "none";

export const buildRerunLine = (files: readonly string[]) =>
	`retry-failed-files: re-running ${files.length} failed file(s) once: ${files.join(", ")}\n`;

export const buildRetryLines = (
	cleared: readonly string[],
	still: readonly string[],
) =>
	`${CLEARED} ${buildFileList(cleared)}\n${STILL_FAILING} ${buildFileList(still)}\n`;
