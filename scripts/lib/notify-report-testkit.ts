import path from "node:path";
import { base, slug } from "./notify-report.js";

export const reportFile = (checker: string): string =>
	path.join(base(), `${slug(checker)}.report.json`);

export const runRecordFile = (checker: string): string =>
	path.join(base(), `${slug(checker)}.run.json`);
