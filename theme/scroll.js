// aesthetik hybrid scroll runtime (zero dependencies, reduced-motion safe)
export function initReveals(selector = ".ak-reveal") {
  const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const hasCssView = CSS.supports?.("animation-timeline", "view()");
  const els = Array.from(document.querySelectorAll(selector));
  if (!els.length || prefersReduced || hasCssView) return () => {};

  for (const el of els) el.setAttribute("data-ak-io", "pending");
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.setAttribute("data-ak-io", "shown");
          io.unobserve(e.target);
        }
      }
    },
    { threshold: 0.12 }
  );
  for (const el of els) io.observe(el);
  return () => io.disconnect();
}

export function bindStickyCanvas(stageEl, canvasEl, drawFrame, frameCount) {
  const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (prefersReduced) {
    drawFrame(0, 0);
    return () => {};
  }
  let raf = 0;
  const render = () => {
    raf = 0;
    const rect = stageEl.getBoundingClientRect();
    const total = Math.max(1, rect.height - window.innerHeight);
    const p = Math.min(1, Math.max(0, -rect.top / total));
    const idx = Math.min(frameCount - 1, Math.round(p * (frameCount - 1)));
    drawFrame(idx, p, canvasEl);
  };
  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(render);
  };
  render();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll, { passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onScroll);
    if (raf) cancelAnimationFrame(raf);
  };
}

export function subscribeThemeUpdates(eventsUrl = "/theme/events", onUpdate) {
  if (typeof EventSource === "undefined") return () => {};
  const es = new EventSource(eventsUrl);
  es.addEventListener("theme.updated", (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      const rev = payload.rev || String(Date.now());
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        const href = link.getAttribute("href") || "";
        if (href.includes("/theme/tokens.css") || href.includes("/theme/scroll.css")) {
          const base = href.split("?")[0];
          link.setAttribute("href", `${base}?v=${encodeURIComponent(rev)}`);
        }
      }
      if (typeof onUpdate === "function") onUpdate(payload);
    } catch {}
  });
  return () => es.close();
}
