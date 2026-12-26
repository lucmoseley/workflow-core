import os from "node:os";
import path from "node:path";

export const BROWSER_SLOT_ENV = "WFC_BROWSER_SLOT";

export const BROWSER_QUEUE_NAME = "wfc-browser-queue";

export const defaultBrowserQueueDir = () =>
	path.join(os.tmpdir(), BROWSER_QUEUE_NAME);
