// Intro splash. The supplied logo is shown whole: fade and scale in, hold, fade out.
// A classic script so it starts before the app modules. The picture is not redrawn.
(() => {
  const IN = 0.8;
  const HOLD = 1.2;
  const OUT = 0.4; // must match the #intro transition in style.css

  const intro = document.getElementById("intro");
  const logo = document.getElementById("intro-logo");
  if (!intro || !logo) return;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    intro.classList.add("done");
    setTimeout(() => intro.remove(), OUT * 1000 + 100);
  };

  const easeOut = (u) => 1 - (1 - u) ** 3;

  const place = (opacity, scale) => {
    logo.style.opacity = String(opacity);
    logo.style.transform = `scale(${scale})`;
  };

  const frame = (t0) => {
    if (finished) return;
    const t = (performance.now() - t0) / 1000;
    if (t < IN) {
      const e = easeOut(t / IN);
      place(e, 0.96 + 0.04 * e);
      requestAnimationFrame(() => frame(t0));
      return;
    }
    place(1, 1);
    if (t < IN + HOLD) {
      requestAnimationFrame(() => frame(t0));
      return;
    }
    finish();
  };

  const start = () => {
    if (still) {
      setTimeout(finish, HOLD * 1000);
      return;
    }
    place(0, 0.96);
    requestAnimationFrame(() => frame(performance.now()));
  };

  if (logo.complete && logo.naturalWidth) start();
  else {
    logo.addEventListener("load", start, { once: true });
    logo.addEventListener("error", () => finish(), { once: true });
  }
})();
