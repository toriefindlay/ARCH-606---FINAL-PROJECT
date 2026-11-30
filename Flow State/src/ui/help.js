import { $ } from "../core/dom.js?v=16";

const openBtn = $("help-open");
const panel = $("help-panel");
const closeBtn = $("help-close");
const margin = 8;

function place() {
  const rect = openBtn.getBoundingClientRect();
  const width = Math.min(300, window.innerWidth - margin * 2);
  panel.style.width = `${width}px`;

  const below = window.innerHeight - rect.bottom - margin - 8;
  panel.style.maxHeight = `${Math.max(120, Math.min(below, window.innerHeight - margin * 2))}px`;

  let left = rect.right - width;
  left = Math.min(Math.max(margin, left), window.innerWidth - width - margin);
  let top = rect.bottom + 8;
  const height = panel.offsetHeight;
  if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - height - margin);
  }
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

function isOpen() {
  return !panel.hidden;
}

function open() {
  panel.hidden = false;
  openBtn.setAttribute("aria-expanded", "true");
  place();
  closeBtn.focus();
}

function close() {
  if (panel.hidden) return;
  panel.hidden = true;
  openBtn.setAttribute("aria-expanded", "false");
  openBtn.focus();
}

openBtn.addEventListener("click", () => (isOpen() ? close() : open()));
closeBtn.addEventListener("click", close);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isOpen()) {
    event.preventDefault();
    close();
  }
});

window.addEventListener("resize", () => {
  if (isOpen()) place();
});
