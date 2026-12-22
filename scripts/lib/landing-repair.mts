import { originLabel } from "./issue-origin.js";
import { URGENT_LABEL } from "./urgent-label.js";

const LANDER_CODE =
	/^scripts\/(?:queue-lander|lib\/queue-lander[^/]*|lib\/lander-[^/]*)\.(?:js|mts)$/;

export const isLanderCode = (file: string): boolean => LANDER_CODE.test(file);

const isLanderFile = (file: string): boolean =>
	isLanderCode(file) ||
	[".js", ".mts"].some((ext) => isLanderCode(file.replace(/\.test\.ts$/, ext)));

const LANDER_ALARM_LABELS = [originLabel("lander-script"), URGENT_LABEL];

export const isLandingRepair = ({
	labels,
	writeSet = [],
}: {
	labels: string[];
	writeSet?: string[];
}): boolean =>
	LANDER_ALARM_LABELS.every((l) => labels.includes(l)) ||
	(writeSet.length > 0 && writeSet.every(isLanderFile));
