import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const CHAT_ROOT = resolve(import.meta.dirname, "..");
const BUILD_CACHE_FOLDERS = [".next", ".next-integration"];
const GENERATED_TYPE_FOLDERS = BUILD_CACHE_FOLDERS.flatMap((cache) => [join(cache, "types"), join(cache, "dev", "types")]);
const DELETED_ROUTE = join(CHAT_ROOT, "src", "app", "api", "deleted-route-probe", "route.js");

function generatedTypesImporting(route: string, generatedTypeFolder: string) {
  const routeImport = relative(generatedTypeFolder, route).replaceAll("\\", "/");
  return `import "${routeImport}";\nexport {};\n`;
}

test("the type check passes when the build cache holds generated types for a deleted route", () => {
  const cachesAbsentBeforeTest = BUILD_CACHE_FOLDERS.map((cache) => join(CHAT_ROOT, cache)).filter((cache) => !existsSync(cache));
  const staleTypeFiles = GENERATED_TYPE_FOLDERS.map((folder) => join(CHAT_ROOT, folder, "deleted-route-probe.ts"));
  try {
    for (const file of staleTypeFiles) {
      const generatedTypeFolder = resolve(file, "..");
      mkdirSync(generatedTypeFolder, { recursive: true });
      writeFileSync(file, generatedTypesImporting(DELETED_ROUTE, generatedTypeFolder));
    }
    const typeCheck = spawnSync("npm run typecheck", { cwd: CHAT_ROOT, shell: true, encoding: "utf8" });
    assert.equal(typeCheck.status, 0, `generated types for a deleted route must not fail npm run typecheck:\n${typeCheck.stdout}\n${typeCheck.stderr}`);
  } finally {
    for (const file of staleTypeFiles) rmSync(file, { force: true });
    for (const cache of cachesAbsentBeforeTest) rmSync(cache, { recursive: true, force: true });
  }
});
