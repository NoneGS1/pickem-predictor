// Clones (or updates) Valve's Regional Standings repo into .cache/vrs.
// It holds monthly VRS snapshots plus per-roster match tables we turn into a dataset.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
const dir = ".cache/vrs";
mkdirSync(".cache", { recursive: true });
const url = "https://github.com/ValveSoftware/counter-strike_regional_standings.git";
if (existsSync(dir)) execSync(`git -C ${dir} pull --ff-only`, { stdio: "inherit" });
else execSync(`git clone --depth 1 ${url} ${dir}`, { stdio: "inherit" });
