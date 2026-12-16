import { seatProfile } from "./chrome-profile.js";
import { recordAfter, recordBefore } from "./chrome-windows.mts";

interface At {
	root: string;
	sid: string;
	command: string;
}

export interface LaunchPorts {
	session: string;
	root: string;
	recordBefore: (at: At) => void;
	recordAfter: (at: At) => void;
}

export function buildHostPorts() {
	return {
		recordBefore: (at: At) =>
			recordBefore({ ...at, seatProfile: (seat) => seatProfile(seat) }),
		recordAfter: (at: At) => recordAfter(at),
	};
}
