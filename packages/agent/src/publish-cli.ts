import { loadConfig, loadEnvFile } from "./config.ts";
import { publishData, publishSite } from "./loop.ts";

// `pnpm publish:site` pushes the built dashboard plus data; `pnpm publish:data` pushes data only.
loadEnvFile();
const config = loadConfig();
if (process.argv[2] === "data") publishData(config);
else publishSite(config);
