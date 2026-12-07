import { startRootWorker } from "../createRoot";
import { LightClientRoot } from "../roots/LightClientRoot";

startRootWorker(LightClientRoot, { threadName: "lc" });
