// Evaluated only on the official library. Return a small, fixed DTO, never page HTML or links.
(() => {
  if (location.origin !== "https://accounts.booth.pm" || !/^\/library\/?$/.test(location.pathname)
      || !/^(?:\?page=[1-9]\d{0,4})?$/.test(location.search)) return {state:"login"};
  if (document.readyState === "loading") return {state:"waiting"};
  const page = Number(location.search.slice(6) || 1);
  const main = document.querySelector("main,[role=main],.l-main,#main") || document.body;
  if (!main) return {state:"waiting"};
  const text = main.innerText.slice(0, 800);
  if (/too many requests|アクセスが集中|アクセス制限|rate limit|^429\b|^503\b|captcha|ロボットではありません/i.test(text))
    return {state:"blocked"};
  const containers = ".l-library-item,.library-item,[data-product-id],div.bg-white.p-16";
  const cards = [...main.querySelectorAll(containers)].filter(el =>
    !el.closest("aside,nav,header,footer") &&
    (!el.matches("div.bg-white.p-16") || el.querySelector("a[href*='/items/'],.js-download-button")));
  if (!cards.length) return {state:"waiting"};
  if (cards.length > 200) return {state:"unsupported"};
  const clean = s => (s || "").replace(/[\s\u0000-\u001f\u007f]+/g," ").trim().slice(0,300);
  const items = [];
  let missing = 0;
  for (const card of cards) {
    const matches = new Map();
    for (const a of card.querySelectorAll("a[href*='/items/']")) {
      let u;
      try { u = new URL(a.href,location.href); } catch { continue; }
      if (u.protocol !== "https:" || u.port || u.username || u.password ||
          !/(^|\.)booth\.pm$/.test(u.hostname)) continue;
      const id = u.pathname.match(/^\/(?:[a-z-]+\/)?items\/([1-9]\d{0,15})\/?$/i)?.[1];
      if (id && (!matches.has(id) || clean(a.textContent))) matches.set(id,a);
    }
    const explicit = card.getAttribute("data-product-id");
    if (matches.size !== 1 || (explicit && !matches.has(explicit))) { missing++; continue; }
    const [[id,link]] = matches;
    const title = clean(card.querySelector(".library-item-title,.item-name,[data-title],.font-bold.break-all,h2,h3,h4")?.textContent)
      || clean(link.textContent) || clean(link.querySelector?.("img")?.alt) || ("BOOTH #"+id);
    const shop = clean(card.querySelector(".shop-name,.library-item-shop,.item-creator,[data-shop-name],.text-text-gray600.break-all")?.textContent);
    items.push({id,title,shop});
  }
  if (!items.length) return {state:"unsupported"};
  let more = false;
  for (const a of document.querySelectorAll("a[href*='page='],link[rel=next],a[rel=next]")) {
    let u;
    try { u = new URL(a.href,location.href); } catch { continue; }
    if (u.origin === location.origin && /^\/library\/?$/.test(u.pathname)
        && Number(u.searchParams.get("page")) > page) more=true;
  }
  return {state:"page",page,more,missing,items};
})()
