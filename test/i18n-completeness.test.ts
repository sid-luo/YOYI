import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const EXPECTED_LOCALES = ["en", "zh-CN", "zh-TW", "ja", "ko", "de", "fr", "es", "pt-BR", "ru"];

function extractPlaceholders(str: string): string[] {
  return [...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1] ?? "").sort();
}

async function fetchAssetText(pathname: string): Promise<string> {
  const res = await SELF.fetch(`https://example.com${pathname}`);
  expect(res.status, `GET ${pathname} should return 200`).toBe(200);
  return res.text();
}

describe("Lightscout standard I18N architecture & 10-locale completeness", () => {
  it("serves all 10 locale JSON bundles via ASSETS with identical keys, non-empty values, and matching vars", async () => {
    const en = JSON.parse(await fetchAssetText("/locales/en.json")) as Record<string, string>;
    const enKeys = Object.keys(en).sort();
    expect(enKeys.length).toBeGreaterThan(350);

    for (const code of EXPECTED_LOCALES) {
      const dict = JSON.parse(await fetchAssetText(`/locales/${code}.json`)) as Record<string, string>;
      const keys = Object.keys(dict).sort();

      expect(keys, `${code}.json key set must match en.json`).toEqual(enKeys);
      for (const k of enKeys) {
        const val = dict[k] ?? "";
        const refVal = en[k] ?? "";
        expect(typeof dict[k], `${code}.json[${k}] must be string`).toBe("string");
        expect(val.trim().length, `${code}.json[${k}] must not be empty`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(val),
          `${code}.json[${k}] placeholders must match en.json`,
        ).toEqual(extractPlaceholders(refVal));
      }
    }
  });

  it("wires every index.html data-i18n* attribute and app.js t() call cleanly with zero hardcoded CN/EN branches", async () => {
    const [html, js, enRaw] = await Promise.all([
      fetchAssetText("/"),
      fetchAssetText("/app.js"),
      fetchAssetText("/locales/en.json"),
    ]);
    const en = JSON.parse(enRaw) as Record<string, string>;

    const htmlKeys = [...html.matchAll(/data-i18n(?:-[a-z]+)?="([a-z0-9_]+)"/g)].map((m) => m[1] ?? "");
    expect(htmlKeys.length).toBeGreaterThan(100);
    for (const k of htmlKeys) {
      expect(k in en, `Missing key referenced in index.html: ${k}`).toBe(true);
    }

    const jsKeys = [...js.matchAll(/\bt\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1] ?? "");
    expect(jsKeys.length).toBeGreaterThan(100);
    for (const k of jsKeys) {
      expect(k in en, `Missing key referenced in app.js: ${k}`).toBe(true);
    }

    const nonCommentLines = js.split("\n").filter((l) => !l.trim().startsWith("//"));
    const hardcodedBranches = nonCommentLines.filter((l) => /state\.lang\s*===|\bisZh\b/.test(l));
    const rawCjkLines = nonCommentLines.filter((l) => /[\u4e00-\u9fff]/.test(l));
    expect(hardcodedBranches, "app.js should not contain hardcoded zh/en branches").toEqual([]);
    expect(rawCjkLines, "app.js should not contain raw CJK strings").toEqual([]);

    for (const code of EXPECTED_LOCALES) {
      expect(html).toContain(`<option value="${code}">`);
    }

    // Prevent stale localStorage i18n cache when new keys ship with updated app.js
    const htmlJsVer = /\/app\.js\?v=([a-z0-9_.-]+)/i.exec(html)?.[1];
    const localeVer = /const\s+LOCALE_VER\s*=\s*"([^"]+)"/.exec(js)?.[1];
    expect(htmlJsVer, "index.html should version /app.js?v=...").toBeTruthy();
    expect(localeVer, "app.js should declare LOCALE_VER").toBeTruthy();
    expect(localeVer, "LOCALE_VER must match index.html /app.js?v= so browsers invalidate old cached locales").toBe(htmlJsVer);
  });
});
