import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const CHAT_ROOT = resolve(import.meta.dirname, "..");

// The folders where the dev server, the build and the integration run leave generated route types.
const GENERATED_TYPE_FOLDERS = [
  ".next/types",
  ".next/dev/types",
  ".next-integration/types",
  ".next-integration/dev/types",
];

// What Next.js generates for a route: an import of the route module. The route was since deleted.
const STALE_ROUTE_TYPES = 'import "../../src/app/api/deleted-route-probe/route.js";\nexport {};\n';

test("the type check passes when the build cache holds generated types for a deleted route", () => {
  const planted: string[] = [];
  const created: string[] = [];
  try {
    for (const folder of GENERATED_TYPE_FOLDERS) {
      const depth = folder.split("/").length;
      const file = join(CHAT_ROOT, folder, "deleted-route-probe.ts");
      // Remember the outermost folder this test creates, so a fresh checkout is left without a cache.
      let outermost = dirname(file);
      if (!existsSync(outermost)) {
        while (!existsSync(dirname(outermost))) outermost = dirname(outermost);
        created.push(outermost);
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, STALE_ROUTE_TYPES.replace("../../", "../".repeat(depth)));
      planted.push(file);
    }
    const run = spawnSync("npm run typecheck", { cwd: CHAT_ROOT, shell: true, encoding: "utf8" });
    assert.equal(run.status, 0, `npm run typecheck failed:\n${run.stdout}\n${run.stderr}`);
  } finally {
    for (const file of planted) rmSync(file, { force: true });
    for (const folder of created) rmSync(folder, { recursive: true, force: true });
  }
});
