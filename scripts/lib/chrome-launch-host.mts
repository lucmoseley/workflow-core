import { seatProfile } from "./chrome-profile.mts";
import { recordAfter, recordBefore } from "./chrome-windows.mts";

interface At {
	root: string;
	sid: string;
	command: string;
}

export interface LaunchPorts {
	session: string;
	root: string;
	log: (what: string, detail?: string) => void;
	recordBefore: (at: At) => string | null;
	recordAfter: (at: At) => string | null;
}

export function buildHostPorts() {
	return {
		recordBefore: (at: At) => recordBefore({ ...at, seatProfile }),
		recordAfter,
	};
}
