#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const vendoredSpec = path.join(root, "contract", "v1.yaml");
const sourcePath = path.join(root, "contract", "SOURCE.json");
const outFile = path.join(
  root,
  "packages/core/src/contract/openapi.g.ts",
);
const generatorBin = path.join(
  root,
  "node_modules/.bin/openapi-typescript",
);
const generatorPkg = path.join(
  root,
  "node_modules/openapi-typescript/package.json",
);

const OPENAPI_TYPESCRIPT_ARGS = [
  "--root-types",
  "--root-types-no-schema-prefix",
];

const FIX = "Run `npm run contract:generate` to fix.";

function loadSource() {
  return JSON.parse(fs.readFileSync(sourcePath, "utf8"));
}

function sha256File(filePath) {
  const data = fs.readFileSync(filePath);
  return createHash("sha256").update(data).digest("hex");
}

function runOpenapiTypescript(spec, output) {
  const result = spawnSync(
    generatorBin,
    [spec, "-o", output, ...OPENAPI_TYPESCRIPT_ARGS],
    { cwd: root, encoding: "utf8" },
  );
  if (result.status !== 0) {
    console.error(
      result.stderr || result.stdout || "openapi-typescript failed",
    );
    process.exit(result.status ?? 1);
  }
}

function bytesEqual(a, b) {
  const bufA = fs.readFileSync(a);
  const bufB = fs.readFileSync(b);
  return bufA.length === bufB.length && bufA.equals(bufB);
}

function fail(message) {
  console.error(message);
  console.error(FIX);
  process.exit(1);
}

function verifyGeneratorVersion(source) {
  const pinned = source.generator?.version;
  const name = source.generator?.name ?? "openapi-typescript";
  if (!pinned) {
    fail("contract/SOURCE.json is missing generator.version.");
  }
  if (!fs.existsSync(generatorPkg)) {
    fail(`${name} is not installed.`);
  }
  const installed = JSON.parse(fs.readFileSync(generatorPkg, "utf8")).version;
  if (installed !== pinned) {
    fail(
      `Generator version mismatch: installed ${name}@${installed}, pinned ${pinned}.`,
    );
  }
}

function verifySpecSha256(source, specPath = vendoredSpec) {
  const expected = source.sha256;
  if (!expected) {
    fail("contract/SOURCE.json is missing sha256.");
  }
  if (!fs.existsSync(specPath)) {
    fail(`OpenAPI spec not found: ${path.relative(root, specPath)}`);
  }
  const actual = sha256File(specPath);
  if (actual !== expected) {
    const label =
      specPath === vendoredSpec ? "Vendored spec" : "Spec";
    fail(
      `${label} sha256 mismatch.\n  expected: ${expected}\n  actual:   ${actual}`,
    );
  }
}

function generate(spec = vendoredSpec) {
  runOpenapiTypescript(spec, outFile);
}

function check(opts = {}) {
  const source = loadSource();
  const spec = opts.spec ?? vendoredSpec;

  verifyGeneratorVersion(source);
  verifySpecSha256(source, spec);

  if (!fs.existsSync(outFile)) {
    fail(`Committed types missing: ${path.relative(root, outFile)}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-types-"));
  const tmpOut = path.join(tmpDir, "openapi.g.ts");
  try {
    runOpenapiTypescript(spec, tmpOut);
    if (!bytesEqual(tmpOut, outFile)) {
      fail(
        `Generated contract types are out of date (byte compare failed).`,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function usage() {
  console.error(`Usage:
  node scripts/contract-types.mjs generate
  node scripts/contract-types.mjs check [--spec <path>]`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const command = argv[0];
if (!command) {
  usage();
}

let specPath;
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === "--spec") {
    specPath = argv[++i];
    if (!specPath) {
      console.error("--spec requires a path");
      usage();
    }
  } else {
    console.error(`Unknown argument: ${argv[i]}`);
    usage();
  }
}

if (command === "generate") {
  if (specPath) {
    console.error("generate does not accept --spec");
    usage();
  }
  generate();
} else if (command === "check") {
  check({ spec: specPath });
} else {
  usage();
}