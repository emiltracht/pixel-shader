// The contact address is never written out in the page source, so simple
// scrapers don't find it. People see a normal mailto link (and, without
// JavaScript, "contact [at] emil [dot] art").
for (const el of document.querySelectorAll(".mail")) {
  const addr = `${el.dataset.u}@${el.dataset.d}`;
  const a = document.createElement("a");
  a.href = `mailto:${addr}`;
  a.textContent = addr;
  el.replaceWith(a);
}
