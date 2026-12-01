import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import nextConfig from "../next.config";

const CHAT_ROOT = resolve(import.meta.dirname, "..");
const BUILD_CACHE_FOLDERS = [".next", ".next-integration"];
const TYPES_THE_BUILD_REGENERATES = join(".next", "types");
const GENERATED_TYPE_FOLDERS = BUILD_CACHE_FOLDERS.flatMap((cache) => [join(cache, "types"), join(cache, "dev", "types")]);
const TYPES_THE_BUILD_LEAVES_AS_FOUND = GENERATED_TYPE_FOLDERS.filter((folder) => folder !== TYPES_THE_BUILD_REGENERATES);
const DELETED_ROUTE = join(CHAT_ROOT, "src", "app", "api", "deleted-route-probe", "route.js");

function generatedTypesImporting(route: string, generatedTypeFolder: string) {
  const routeImport = relative(generatedTypeFolder, route).replaceAll("\\", "/");
  return `import "${routeImport}";\nexport {};\n`;
}

function withTypesForDeletedRouteIn(generatedTypeFolders: string[], check: () => void) {
  const cachesAbsentBeforeTest = BUILD_CACHE_FOLDERS.map((cache) => join(CHAT_ROOT, cache)).filter((cache) => !existsSync(cache));
  const staleTypeFiles = generatedTypeFolders.map((folder) => join(CHAT_ROOT, folder, "deleted-route-probe.ts"));
  try {
    for (const file of staleTypeFiles) {
      const generatedTypeFolder = resolve(file, "..");
      mkdirSync(generatedTypeFolder, { recursive: true });
      writeFileSync(file, generatedTypesImporting(DELETED_ROUTE, generatedTypeFolder));
    }
    check();
  } finally {
    for (const file of staleTypeFiles) rmSync(file, { force: true });
    for (const cache of cachesAbsentBeforeTest) rmSync(cache, { recursive: true, force: true });
  }
}

function run(command: string) {
  return spawnSync(command, { cwd: CHAT_ROOT, shell: true, encoding: "utf8" });
}

test("the type check passes when the build cache holds generated types for a deleted route", () => {
  withTypesForDeletedRouteIn(GENERATED_TYPE_FOLDERS, () => {
    const typeCheck = run("npm run typecheck");
    assert.equal(typeCheck.status, 0, `generated types for a deleted route must not fail npm run typecheck:\n${typeCheck.stdout}\n${typeCheck.stderr}`);
  });
});

test("the build's type check passes when the dev server left generated types for a deleted route", () => {
  const buildTsconfig = nextConfig.typescript?.tsconfigPath ?? "tsconfig.json";
  withTypesForDeletedRouteIn(TYPES_THE_BUILD_LEAVES_AS_FOUND, () => {
    const typeCheck = run(`npx tsc --noEmit --project ${buildTsconfig}`);
    assert.equal(typeCheck.status, 0, `types the build does not regenerate must not fail its type check (${buildTsconfig}):\n${typeCheck.stdout}\n${typeCheck.stderr}`);
  });
});
