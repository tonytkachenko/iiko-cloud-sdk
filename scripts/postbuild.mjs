import { writeFile } from "node:fs/promises";

// CJS types re-export the one declaration file instead of shipping a duplicate.
// @ts-ignore TS1479: Node 22 require(esm) allows a CJS declaration to re-export ESM types.
await writeFile("dist/index.d.cts", '// @ts-ignore\nexport * from "./index.js";\n');
