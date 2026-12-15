import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
const distDir = resolve(root, "dist");
const publicDir = resolve(root, "public");
const cssOut = resolve(distDir, "output.css");
const tailwindBin = resolve(root, "node_modules/.bin/tailwindcss");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

execFileSync(
  tailwindBin,
  ["-i", "./src/input.css", "-o", "./dist/output.css", "--minify"],
  { stdio: "inherit" },
);

const css = readFileSync(cssOut, "utf8");

// Guard against regressions where Tailwind fails to emit desktop/mobile header breakpoints.
const requiredPatterns = [
  /@media\s*\(min-width:\s*64rem\)/,
  /\.lg\\:flex\{display:flex\}/,
  /\.lg\\:hidden\{display:none\}/,
];
for (const pattern of requiredPatterns) {
  if (!pattern.test(css)) {
    throw new Error(
      `Compiled dist/output.css is missing required responsive rule: ${pattern}`,
    );
  }
}

const hash = createHash("sha256").update(css).digest("hex").slice(0, 8);
const hashedName = `output.${hash}.css`;
copyFileSync(cssOut, resolve(distDir, hashedName));

const pages = ["index.html", "privacy.html", "terms.html", "404.html"];
const forbiddenDashPattern = /\u2014|\u2013|&mdash;|&ndash;|&#8212;|&#8211;/i;
const forbiddenEmailPattern = /email-protection|\[email\s+protected\]/i;
const fontHrefPattern =
  /href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/;

let expectedFontHref = null;

for (const page of pages) {
  const html = readFileSync(resolve(root, page), "utf8");

  if (forbiddenDashPattern.test(html)) {
    throw new Error(
      `${page} contains forbidden em/en dash or dash HTML entity.`,
    );
  }
  if (forbiddenEmailPattern.test(html)) {
    throw new Error(
      `${page} contains forbidden email-protection / [email protected] markup.`,
    );
  }

  const fontMatch = html.match(fontHrefPattern);
  if (!fontMatch) {
    throw new Error(`${page} is missing Google Fonts stylesheet <link>.`);
  }
  if (expectedFontHref === null) {
    expectedFontHref = fontMatch[1];
  } else if (fontMatch[1] !== expectedFontHref) {
    throw new Error(
      `${page} Google Fonts href (${fontMatch[1]}) differs from index.html (${expectedFontHref}).`,
    );
  }

  const rewritten = html.replaceAll("./dist/output.css", `/${hashedName}`);
  writeFileSync(resolve(distDir, page), rewritten, "utf8");
}

cpSync(publicDir, distDir, { recursive: true });
console.log(`Built marketing dist/ with /${hashedName} (${css.length} bytes)`);
