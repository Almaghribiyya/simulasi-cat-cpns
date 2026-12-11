export function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

export function button(label, action, className = "button", attributes = {}) {
  const element = h("button", { type: "button", class: className, ...attributes }, label);
  element.addEventListener("click", action);
  return element;
}

export function link(label, href, className = "") {
  return h("a", { href, class: className }, label);
}

export function formatDate(ms) {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta",
  }).format(ms) + " WIB";
}

export function formatClock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

export const letter = (index) => "ABCDE"[index];

export function heading(title, subtitle) {
  return h("header", { class: "section-heading" },
    h("h1", { tabindex: "-1" }, title), subtitle && h("p", {}, subtitle));
}

export function assetImage(asset, className = "") {
  return h("img", { src: asset.src, alt: asset.alt, class: className, decoding: "async" });
}

export function sourceLinks(sources) {
  return h("ul", { class: "sources" }, sources.map((source) =>
    h("li", {}, h("a", { href: source.url, target: "_blank", rel: "noreferrer noopener" }, source.label))));
}
