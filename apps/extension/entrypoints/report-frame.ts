import { reportFrame } from "@/src/report/frame.ts";

// Injected into each frame of the tab when the user sends a report (src/report/send.ts), and
// nowhere else: what it returns is the report's part about that frame.
export default defineUnlistedScript(() => reportFrame());
