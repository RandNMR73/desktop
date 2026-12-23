import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const files = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
});
const zen = text => text.split("\n").filter(line => !/^\s*(#|\/\/|\*|<!--)/.test(line) && /\bZen\b/.test(line));

test("everything the browser shows calls it Arc, except where donations go", () => {
  const work = mkdtempSync(join(tmpdir(), "app-name-"));
  try {
    cpSync(join(root, "locales/en-US"), join(work, "locales/en-US"), { recursive: true });
    const branding = join(work, "engine/browser/branding/release");
    mkdirSync(join(branding, "locales/en-US"), { recursive: true });
    mkdirSync(join(branding, "content"), { recursive: true });
    writeFileSync(join(branding, "locales/en-US/brand.ftl"),
      "-brand-short-name = Zen\n-brand-full-name = Zen Browser\n-vendor-short-name = Zen OSS Team\n");
    writeFileSync(join(branding, "locales/en-US/brand.properties"), "brandShortName=Zen\n");
    // The engine may link to the sources, which must stay as they are.
    const mark = join(work, "about-wordmark.svg");
    writeFileSync(mark, "source"); symlinkSync(mark, join(branding, "content/about-wordmark.svg"));
    execFileSync("python3", ["-B", join(root, "scripts/copy_language_pack.py"), "en-US"], { cwd: work });

    const copied = join(work, "engine/browser/locales/en-US");
    const left = files(copied).flatMap(path => zen(readFileSync(path, "utf8")).map(line =>
      `${relative(copied, path)}: ${line.trim()}`));
    assert.deepEqual(left, ["browser/zen-library.ftl: .aria-label = Donate to Zen"]);
    const library = readFileSync(join(copied, "browser/zen-general.ftl"), "utf8");
    assert.match(library, /^zen-little-window-title = Little Arc$/m, "message ids are untouched");
    assert.equal(readFileSync(join(branding, "locales/en-US/brand.ftl"), "utf8"),
      "-brand-short-name = Arc\n-brand-full-name = Arc Browser\n-vendor-short-name = Zen OSS Team\n");
    assert.equal(readFileSync(join(branding, "locales/en-US/brand.properties"), "utf8"), "brandShortName=Arc\n");
    assert.match(readFileSync(join(branding, "content/about-wordmark.svg"), "utf8"), />Arc Browser</);
    assert.equal(readFileSync(mark, "utf8"), "source");
  } finally { rmSync(work, { recursive: true }); }
});

test("text written in code calls it Arc", () => {
  const shown = /(?:textContent|label|title|innerText|placeholder|tooltipText)\s*=\s*["'`][^"'`]*\bZen\b|fillText\(\s*["'`][^"'`]*\bZen\b/;
  const found = files(join(root, "src/zen")).filter(path => /\.(mjs|js|xhtml|html)$/.test(path) && !path.includes("/tests/"))
    .flatMap(path => readFileSync(path, "utf8").split("\n").filter(line => shown.test(line) && !line.includes("Donate to Zen"))
      .map(line => `${relative(root, path)}: ${line.trim()}`));
  assert.deepEqual(found, []);
});
