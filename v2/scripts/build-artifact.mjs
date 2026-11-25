// Builds dist-artifact/ and writes artifact.html: a page fragment (no doctype/head/body)
// with the CSS and the whole app (worker included) inlined: no sibling files.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
execSync("npx vite build --config vite.artifact.config.ts", { stdio: "inherit" });
const css = readdirSync("dist-artifact").filter(f => f.endsWith(".css")).map(f => readFileSync(`dist-artifact/${f}`, "utf8")).join("\n");
const js = readFileSync("dist-artifact/app.js", "utf8").replace(/<\/script/gi, "<\\/script");
const html = `<title>Singapore Major Pick'em</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@600;700&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap">
<style>
${css}
</style>
<div id="root"></div>
<script>
${js}
</script>
`;
writeFileSync("dist-artifact/artifact.html", html);
console.log("wrote dist-artifact/artifact.html", readdirSync("dist-artifact"));
