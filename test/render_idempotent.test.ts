import { describe, expect, it } from "vitest";
import { render } from "../src/render.js";

const cfg = { theme: { bg: "#000", fg: "#fff", accent: "#fff", muted: "#888" }, presets: { reddit: { lua: "reddit", name: "reddit", serif: false, uppercaseHeaders: false, accent: "#fff" } } } as any;
const spec = (source: string) => ({ source, format: "html", title: "T", preset: "reddit" }) as any;

describe("shell", () => {
  it("does not duplicate the closing wrapper", async () => {
    const once = await render(spec("<p>x</p>"), cfg);
    const twice = await render(spec(once.html), cfg);
    const count = (s: string) => (s.match(/<\/html>/g) ?? []).length;
    expect(count(once.html)).toBe(1);
    expect(count(twice.html)).toBe(1);
  });
});
