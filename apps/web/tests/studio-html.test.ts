import { describe, expect, it } from "vitest";
import { studioAssetCacheControl, studioHtml } from "../src/lib/studio-assets";

describe("owned Studio authenticated HTML bootstrap", () => {
  it("only reuses the exact current version of a public asset", () => {
    const digest = "a".repeat(64);
    const policy = (path: string) => studioAssetCacheControl(new URL(path, "https://studio.example"), digest);
    expect(policy("/a.css?novart_sha256=" + digest)).toContain("immutable");
    expect(policy("/novart-product-bootstrap.js?v=" + digest)).toContain("immutable");
    for (const path of ["/a.css", "/a.css?v=" + digest, "/a.css?novart_sha256=" + "b".repeat(64),
      "/a.css?novart_sha256=" + digest + "&projectId=other"]) expect(policy(path)).toBe("no-store");
  });

  it("keeps untrusted project text inside escaped JSON before deferred owned scripts", () => {
    const projectName = '$& $$ $\' </script><script>synthetic()</script>\u2028\u2029';
    const bootstrapSha256 = "b".repeat(64);
    const html = studioHtml('<html><head><script src="/home-start-studio.js"></script></head><body></body></html>', { projectName }, bootstrapSha256);
    expect(html).not.toContain('</script><script>synthetic()');
    expect(html).toContain('type="application/x-novart" src="/home-start-studio.js"');
    const context = html.match(/<script id="novart-product-context" type="application\/json">([^<]*)<\/script>/)?.[1];
    expect(context).toBeDefined();
    expect(JSON.parse(context!).projectName).toBe(projectName);
    expect(html).toContain(`defer src="/novart-product-bootstrap.js?v=${bootstrapSha256}"`);
    expect(html).toContain(`integrity="sha256-${Buffer.from(bootstrapSha256, "hex").toString("base64")}"`);
    expect(html).toContain("novart-startup-error");
    expect(html.indexOf('id="novart-product-context"')).toBeLessThan(html.indexOf('defer src="/novart-product-bootstrap.js?v='));
  });

  it("changes the bootstrap request when the compiled content hash changes", () => {
    const source = "<html><head></head><body></body></html>";
    const previous = studioHtml(source, {}, "a".repeat(64));
    const current = studioHtml(source, {}, "b".repeat(64));
    expect(previous).not.toBe(current);
    expect(current).toContain(`src="/novart-product-bootstrap.js?v=${"b".repeat(64)}"`);
    expect(current).not.toContain('src="/novart-product-bootstrap.js"');
  });

  it("uses fresh addresses only on explicit retry without reflecting arbitrary input", () => {
    const hash = "c".repeat(64);
    const source = `<html><head><link rel="stylesheet" href="/a.css?novart_sha256=${hash}"><script src="/b.js?lang=zh&amp;novart_sha256=${hash}#one"></script></head></html>`;
    const retry = "1798633433892";
    const rendered = studioHtml(source, {}, hash, retry);
    expect(rendered.split("&amp;novart_refresh=" + retry)).toHaveLength(4);
    expect(rendered).toContain(`?lang=zh&amp;novart_sha256=${hash}&amp;novart_refresh=${retry}#one`);
    expect(rendered).toContain('integrity="sha256-' + Buffer.from(hash, "hex").toString("base64") + '"');
    expect(studioAssetCacheControl(new URL("/a.css?novart_sha256=" + hash + "&novart_refresh=" + retry, "https://studio.example"), hash)).toBe("no-store");
    for (const invalid of [null, "", "1234", '1798633433892" onload="x', "1798633433892\n"]) {
      expect(studioHtml(source, {}, hash, invalid)).toBe(studioHtml(source, {}, hash));
    }
  });

  it("rejects missing or malformed bootstrap hashes before emitting HTML", () => {
    const invalid: unknown[] = [undefined, null, "", "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), '" onload="synthetic()', 123];
    for (const hash of invalid) {
      expect(() => studioHtml("<html><head></head></html>", {}, hash as string)).toThrow("Invalid studio bootstrap checksum");
    }
  });
});
