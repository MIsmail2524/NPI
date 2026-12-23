/* ============================================================
   NPI Global Trading — storefront single-page app
   ============================================================ */
'use strict';

(() => {
  const { html, mount, $, $$, api, money, toast } = NPI;
  const ICON = NPI_ICONS.svg;

  const state = {
    user: null,
    store: null,
    cart: NPI.store.get('npi_cart', []),
    wish: NPI.store.get('npi_wish', []),
    recent: NPI.store.get('npi_recent', []),
    cleanup: [],
    lastQuote: null
  };
  const saveCart = () => { NPI.store.set('npi_cart', state.cart); updateCartCount(); };
  const saveWish = () => NPI.store.set('npi_wish', state.wish);

  /* ============================================================
     small building blocks
     ============================================================ */
  const stars = (avg) => {
    if (!avg) return '';
    const full = Math.round(avg);
    return html`<span class="stars" aria-label="${avg} out of 5">${'★'.repeat(full)}${'☆'.repeat(5 - full)}</span>`;
  };
  const visual = (p, cls = '', eager = false) => (p.images?.[0]
    ? html`<img src="${p.images[0]}" alt="${p.name}" class="${cls}" ${eager ? '' : html`loading="lazy"`} decoding="async" draggable="false">`
    : html`<span class="no-photo" aria-hidden="true">📷</span>`);
  const photo = (src, alt = '') => (src ? html`<img src="${src}" alt="${alt}" loading="lazy" decoding="async" draggable="false">` : html`<span class="no-photo">📷</span>`);

  /** A product "reel": real photo that plays a short motion clip on hover / when centred on phones. */
  function reel(p, { eager = false, tag = '▶ In action' } = {}) {
    const imgs = (p.images || []).slice(0, 4);
    if (!imgs.length) return html`<div class="reel"><span class="no-photo">📷</span></div>`;
    return html`<div class="reel" data-motion="${p.motion || 'zoom'}" data-imgs="${JSON.stringify(imgs)}" ${p.video ? html`data-video="${p.video}"` : ''}>
      <img class="reel-img is-on" src="${imgs[0]}" alt="${p.name}" ${eager ? '' : html`loading="lazy"`} decoding="async" draggable="false">
      <div class="reel-bar"><span></span></div><span class="reel-tag">${tag}</span>
    </div>`;
  }

  const FRAME_MS = 1600;
  function playReel(el) {
    if (!el || el._playing || NPI.prefersReducedMotion() || document.body.classList.contains('no-videos')) return;
    let imgs; try { imgs = JSON.parse(el.dataset.imgs || '[]'); } catch { imgs = []; }
    if (!imgs.length) return;
    el._playing = true;
    el.classList.add('playing');
    el.style.setProperty('--frame', `${FRAME_MS}ms`);
    if (el.dataset.video) {
      let v = el.querySelector('video');
      if (!v) {
        v = document.createElement('video');
        v.className = 'reel-video'; v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'none';
        v.src = el.dataset.video; el.prepend(v);
      }
      el.classList.add('playing-video');
      v.play().catch(() => {});
      return;
    }
    const motion = el.dataset.motion || 'zoom';
    const frames = [];
    imgs.forEach((src, i) => { frames.push({ src, cls: `m-${motion}` }); frames.push({ src, cls: 'm-closeup' }); if (i >= 2) return; });
    let a = el.querySelector('.reel-img');
    let b = el.querySelectorAll('.reel-img')[1];
    if (!b) { b = a.cloneNode(); b.classList.remove('is-on'); b.removeAttribute('loading'); a.after(b); }
    let i = 0;
    const bar = el.querySelector('.reel-bar span');
    const step = () => {
      const f = frames[i % frames.length];
      const cur = el.querySelector('.reel-img.is-on');
      let target = cur;
      if (cur.getAttribute('src') !== f.src) {
        target = cur === a ? b : a;
        target.src = f.src;
        cur.classList.remove('is-on');
        target.classList.add('is-on');
      }
      target.className = target.className.replace(/\bm-\w+/g, '').trim();
      void target.offsetWidth;
      target.classList.add(f.cls);
      if (bar) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; }
      i++;
    };
    step();
    el._timer = setInterval(step, FRAME_MS);
  }
  function stopReel(el) {
    if (!el || !el._playing) return;
    el._playing = false;
    clearInterval(el._timer);
    el.classList.remove('playing', 'playing-video');
    el.querySelector('video')?.pause();
    const imgs = el.querySelectorAll('.reel-img');
    imgs.forEach((im, k) => { im.className = `reel-img${k === 0 ? ' is-on' : ''}`; });
    try { const first = JSON.parse(el.dataset.imgs)[0]; if (imgs[0]) imgs[0].src = first; } catch { /* ignore */ }
  }
  // hover (desktop) and focus (keyboard)
  document.addEventListener('mouseover', (e) => {
    const host = e.target.closest('[data-reel-host]'); if (!host) return;
    const r = host.querySelector('.reel'); if (r && !r._playing) playReel(r);
  });
  document.addEventListener('mouseout', (e) => {
    const host = e.target.closest('[data-reel-host]'); if (!host || host.contains(e.relatedTarget)) return;
    stopReel(host.querySelector('.reel'));
  });
  document.addEventListener('focusin', (e) => { const h = e.target.closest('[data-reel-host]'); if (h) playReel(h.querySelector('.reel')); });
  document.addEventListener('focusout', (e) => { const h = e.target.closest('[data-reel-host]'); if (h && !h.contains(e.relatedTarget)) stopReel(h.querySelector('.reel')); });
  // touch screens: the card closest to the middle of the screen plays by itself
  const touchMode = window.matchMedia('(hover: none)').matches;
  const centreObs = touchMode && 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((en) => { const r = en.target.querySelector('.reel'); if (en.isIntersecting) playReel(r); else stopReel(r); });
  }, { rootMargin: '-38% 0px -38% 0px' }) : null;
  const observeReels = (root) => { if (centreObs) $$('[data-reel-host]', root).forEach((h) => { if (!h._obs) { h._obs = true; centreObs.observe(h); } }); };

  /* ---------- product videos: hover = live preview of the working demo, click = full video ---------- */
  let activePreview = null;
  function startPreview(host) {
    if (!(typeof NPI_DEMO !== 'undefined') || NPI.prefersReducedMotion() || activePreview?.host === host) return;
    stopPreview();
    const p = productIndex.get(Number(host.dataset.demoHost));
    if (!p || !p.images.length) return;
    const box = document.createElement('div'); box.className = 'demo-preview';
    const entry = { host, box, player: null, dead: false };
    activePreview = entry;
    host._previewTimer = setTimeout(async () => {
      if (entry.dead) return;
      host.append(box); host.classList.add('previewing');
      entry.player = await NPI_DEMO.create(box, p, { mode: 'preview' });
      if (entry.dead) entry.player?.destroy();
    }, 180);
  }
  function stopPreview() {
    const e = activePreview; if (!e) return;
    activePreview = null; e.dead = true; clearTimeout(e.host._previewTimer);
    e.player?.destroy(); e.box.remove(); e.host.classList.remove('previewing');
  }
  function openVideo(p) {
    stopPreview();
    if (!(typeof NPI_DEMO !== 'undefined') || !p) return;
    NPI_DEMO.openModal(p, { onBuy: (btn) => addToCart(p, 1, btn) });
  }
  if (!touchMode) {
    document.addEventListener('mouseover', (e) => { const h = e.target.closest('[data-demo-host]'); if (h) startPreview(h); });
    document.addEventListener('mouseout', (e) => { const h = e.target.closest('[data-demo-host]'); if (h && !h.contains(e.relatedTarget) && activePreview?.host === h) stopPreview(); });
  }
  const demoObs = touchMode && 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) startPreview(en.target); else if (activePreview?.host === en.target) stopPreview(); });
  }, { rootMargin: '-40% 0px -40% 0px' }) : null;
  const observeDemos = (root) => { if (demoObs) $$('[data-demo-host]', root).forEach((h) => { if (!h._dobs) { h._dobs = true; demoObs.observe(h); } }); };
  const badgeClass = (theme) => ({ jumma: 'badge-jumma', flash: 'badge-flash', clearance: 'badge-clearance' }[theme] || 'badge-sale');

  function priceHTML(pr, big = false) {
    return html`<div class="price-row">
      <span class="price ${pr.onSale ? 'is-sale' : ''}">${money(pr.price)}</span>
      ${pr.onSale ? html`<span class="price-old">${money(pr.list)}</span><span class="save-pill">−${pr.savePercent}%</span>` : ''}
      ${big && pr.onSale ? html`<span class="save-pill">You save ${money(pr.list - pr.price)}</span>` : ''}
    </div>`;
  }
  function stockHTML(s) {
    if (s.status === 'out') return html`<div class="stock-line out">Out of stock</div>`;
    if (s.status === 'low') return html`<div class="stock-line low">Hurry, only ${s.left} left</div>`;
    return html`<div class="stock-line">In stock, ready to ship</div>`;
  }

  function productCard(p) {
    const pr = p.pricing;
    const isNew = p.isNew;
    const wished = state.wish.includes(p.id);
    return html`<article class="card ${p.stock.status === 'out' ? 'is-out' : ''}" data-id="${p.id}">
      <div class="card-badges">
        ${pr.onSale ? html`<span class="badge ${badgeClass(pr.theme)}">${pr.label || 'Sale'} −${pr.savePercent}%</span>` : ''}
        ${p.stock.status === 'out' ? html`<span class="badge badge-out">Sold out</span>` : ''}
        ${p.sold >= 10 && p.stock.status !== 'out' ? html`<span class="badge badge-hot">🔥 Best seller</span>` : ''}
        ${isNew ? html`<span class="badge badge-new">New</span>` : ''}
      </div>
      <button class="wish-btn ${wished ? 'on' : ''}" type="button" data-wish="${p.id}" aria-pressed="${wished}" aria-label="Save ${p.name} to wishlist">${wished ? '♥' : '♡'}</button>
      <a class="card-media" href="/product/${p.slug}" data-demo-host="${p.id}" aria-label="Watch ${p.name} in action">${reel(p)}${p.images.length ? html`<span class="play-hint">▶ Watch it work</span>` : ''}</a>
      <div class="card-body">
        <div class="card-cat">${p.category?.name || 'Tools'}</div>
        <a class="card-title" href="/product/${p.slug}" data-link>${p.name}</a>
        ${p.rating.count ? html`<div class="rating">${stars(p.rating.avg)} <span>(${p.rating.count})</span></div>` : ''}
        ${priceHTML(pr)}
        ${pr.endsInSec ? html`<div class="card-cd">⏱ Deal ends in <span data-countdown="${pr.endsInSec}" data-done="ended"></span></div>` : ''}
        ${stockHTML(p.stock)}
        <div class="card-actions">
          ${p.stock.status === 'out'
            ? html`<a class="btn btn-ghost-dark btn-sm" href="/product/${p.slug}" data-link>View details</a>`
            : html`<button class="btn btn-primary btn-sm" type="button" data-add="${p.id}">Add to cart</button>`}
          <button class="btn btn-ghost-dark btn-sm qa-btn" type="button" data-quick="${p.slug}" aria-label="Quick view ${p.name}">👁</button>
        </div>
      </div>
    </article>`;
  }

  const productIndex = new Map(); // id → product, for add-to-cart from cards
  const remember = (list) => { for (const p of list) productIndex.set(p.id, p); return list; };

  /* ---------- 3D tilt that follows the cursor ---------- */
  function attachTilt(root = document) {
    if (NPI.prefersReducedMotion() || !window.matchMedia('(hover: hover)').matches) return;
    $$('[data-tilt]', root).forEach((stage) => {
      if (stage._tilt) return; stage._tilt = true;
      const target = () => stage.querySelector('.tool-svg, img:not(.alt-img)');
      stage.addEventListener('mousemove', (e) => {
        const r = stage.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5; const y = (e.clientY - r.top) / r.height - 0.5;
        const t = target(); if (t) t.style.transform = `rotateY(${x * 40}deg) rotateX(${-y * 30}deg) scale(1.1)`;
      });
      stage.addEventListener('mouseleave', () => { const t = target(); if (t) t.style.transform = ''; });
    });
  }

  /* ---------- scroll reveal ---------- */
  const revealObs = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); revealObs.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -8% 0px' }) : null;
  const reveal = (root = document) => $$('.reveal', root).forEach((el) => (revealObs ? revealObs.observe(el) : el.classList.add('in')));

  /* ---------- counting numbers ---------- */
  function countUp(root = document) {
    $$('[data-count]', root).forEach((el) => {
      const end = Number(el.dataset.count) || 0;
      if (NPI.prefersReducedMotion() || end < 5) { el.textContent = end.toLocaleString(); return; }
      const t0 = performance.now(); const dur = 1200;
      const step = (t) => { const k = Math.min(1, (t - t0) / dur); el.textContent = Math.round(end * (1 - (1 - k) ** 3)).toLocaleString(); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }

  function wire(root) {
    attachTilt(root); reveal(root); NPI.startCountdowns(root); countUp(root); observeReels(root); observeDemos(root);
  }

  /* ============================================================
     cart
     ============================================================ */
  function updateCartCount(bump = false) {
    const n = state.cart.reduce((a, i) => a + i.qty, 0);
    $('#cartCount').textContent = String(n);
    if (bump) { const b = $('#cartBtn'); b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
  }

  function flyToCart(fromEl, p) {
    if (!fromEl || NPI.prefersReducedMotion()) return;
    const a = fromEl.getBoundingClientRect(); const b = $('#cartBtn').getBoundingClientRect();
    const dot = document.createElement('div');
    dot.className = 'fly-dot';
    mount(dot, p.images?.[0] ? html`<img src="${p.images[0]}" alt="">` : html`🛒`);
    dot.style.left = `${a.left + a.width / 2 - 23}px`; dot.style.top = `${a.top + a.height / 2 - 23}px`;
    document.body.append(dot);
    requestAnimationFrame(() => {
      dot.style.transform = `translate(${b.left + b.width / 2 - (a.left + a.width / 2)}px, ${b.top + b.height / 2 - (a.top + a.height / 2)}px) scale(.4)`;
      dot.style.opacity = '.4';
    });
    setTimeout(() => dot.remove(), 750);
  }

  function addToCart(p, qty = 1, fromEl = null) {
    if (!p || p.stock.status === 'out') { toast('Sorry, this item is out of stock.', { type: 'warn' }); return; }
    const line = state.cart.find((i) => i.productId === p.id);
    if (line) line.qty = Math.min(999, line.qty + qty); else state.cart.push({ productId: p.id, qty });
    saveCart();
    flyToCart(fromEl, p);
    setTimeout(() => updateCartCount(true), 600);
    const total = state.cart.find((i) => i.productId === p.id).qty;
    toast(`Added ${qty} × ${p.name}${total > qty ? ` (now ${total} in cart)` : ''}`, { action: 'View cart', onAction: openDrawer });
    if (p.bulk && total < p.bulk.minQty && total >= p.bulk.minQty - 3) {
      setTimeout(() => toast(`Add ${p.bulk.minQty - total} more to unlock ${p.bulk.percent}% bulk discount!`, { type: 'warn' }), 900);
    }
  }

  async function getQuote() {
    if (!state.cart.length) {
      state.lastQuote = { lines: [], subtotal: 0, savings: 0, delivery: 0, total: 0, toFreeDelivery: 0, freeDeliveryOver: 0 };
      return state.lastQuote;
    }
    const q = await api('/cart/quote', { method: 'POST', body: { items: state.cart } });
    // drop products that no longer exist
    const gone = q.lines.filter((l) => l.problem === 'unavailable').map((l) => l.productId);
    if (gone.length) { state.cart = state.cart.filter((i) => !gone.includes(i.productId)); saveCart(); }
    state.lastQuote = q;
    return q;
  }

  function freeShipHTML(q) {
    if (!q.freeDeliveryOver || !q.subtotal) return '';
    if (q.toFreeDelivery <= 0) return html`<div class="free-ship done">🎉 You've unlocked FREE delivery!</div>`;
    const pct = Math.round((q.subtotal / q.freeDeliveryOver) * 100);
    return html`<div class="free-ship">Add <b>${money(q.toFreeDelivery)}</b> more for <b>FREE delivery</b> 🚚
      <div class="bar"><span data-w="${pct}"></span></div></div>`;
  }

  function linesHTML(q) {
    return q.lines.filter((l) => l.problem !== 'unavailable').map((l) => html`<div class="line" data-line="${l.productId}">
      <div class="line-img">${photo(l.image)}</div>
      <div>
        <a class="line-name" href="/product/${l.slug}" data-link>${l.name}</a>
        <div class="line-meta">${money(l.unit)} each ${l.unit < l.listUnit ? html`<s>${money(l.listUnit)}</s>` : ''} ${l.label ? html`· <span class="label">${l.label}</span>` : ''}</div>
        ${l.bulkOffer ? html`<div class="line-meta">💡 Buy ${l.bulkOffer.minQty}+ to save ${l.bulkOffer.percent}%</div>` : ''}
        ${l.problem === 'out_of_stock' ? html`<div class="line-problem">Sold out, please remove</div>` : ''}
        ${l.problem === 'reduced' ? html`<div class="line-problem">Only ${l.stockLeft} available, quantity reduced</div>` : ''}
        <div class="qty sm">
          <button type="button" data-dec="${l.productId}" aria-label="Decrease">−</button>
          <input type="number" min="1" max="999" value="${l.requested}" data-qty="${l.productId}" aria-label="Quantity">
          <button type="button" data-inc="${l.productId}" aria-label="Increase">+</button>
        </div>
      </div>
      <div class="line-right"><span class="line-total">${money(l.lineTotal)}</span><button class="line-remove" type="button" data-remove="${l.productId}">Remove</button></div>
    </div>`);
  }

  function summaryHTML(q) {
    return html`
      <div class="sum-row"><span>Subtotal</span><span class="mono">${money(q.subtotal)}</span></div>
      ${q.savings > 0 ? html`<div class="sum-row savings"><span>You're saving</span><span class="mono">−${money(q.savings)}</span></div>` : ''}
      <div class="sum-row"><span>Delivery</span><span class="mono">${q.delivery ? money(q.delivery) : 'FREE'}</span></div>
      <div class="sum-row total"><span>Total</span><span>${money(q.total)}</span></div>`;
  }

  function wireCartLines(root, rerender) {
    const setQty = (id, qty) => {
      const it = state.cart.find((i) => i.productId === id); if (!it) return;
      if (qty <= 0) state.cart = state.cart.filter((i) => i.productId !== id); else it.qty = Math.min(999, qty);
      saveCart(); rerender();
    };
    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-inc],[data-dec],[data-remove]'); if (!t) return;
      const id = Number(t.dataset.inc || t.dataset.dec || t.dataset.remove);
      const it = state.cart.find((i) => i.productId === id); if (!it) return;
      if (t.dataset.remove) {
        const removed = { ...it };
        setQty(id, 0);
        toast('Item removed', { action: 'Undo', onAction: () => { state.cart.push(removed); saveCart(); rerender(); } });
      } else setQty(id, it.qty + (t.dataset.inc ? 1 : -1));
    });
    root.addEventListener('change', (e) => {
      if (e.target.matches('[data-qty]')) setQty(Number(e.target.dataset.qty), Math.max(0, Number.parseInt(e.target.value, 10) || 0));
    });
  }

  async function renderDrawer() {
    const body = $('#drawerBody'); const foot = $('#drawerFoot');
    if (!state.cart.length) {
      mount(body, html`<div class="empty"><div class="no-photo">🛒</div><h3>Your cart is empty</h3><p class="muted">Great tools are waiting. Start with today's deals.</p>
        <a class="btn btn-primary" href="/deals" data-link>See deals</a></div>`);
      mount(foot, html``);
      return;
    }
    try {
      const q = await getQuote();
      mount(body, html`${freeShipHTML(q)}${linesHTML(q)}`);
      mount(foot, html`${summaryHTML(q)}
        <a class="btn btn-primary btn-lg btn-block" href="/checkout" data-link>Checkout securely →</a>
        <a class="btn btn-ghost-dark btn-block btn-sm" href="/cart" data-link>View full cart</a>`);
    } catch (err) { mount(body, html`<p class="field-error">${err.message}</p>`); }
  }
  function openDrawer() {
    $('#cartDrawer').classList.add('open'); $('#drawerBackdrop').classList.add('open');
    $('#cartDrawer').setAttribute('aria-hidden', 'false'); document.body.style.overflow = 'hidden';
    renderDrawer(); $('#drawerClose').focus();
  }
  function closeDrawer() {
    $('#cartDrawer').classList.remove('open'); $('#drawerBackdrop').classList.remove('open');
    $('#cartDrawer').setAttribute('aria-hidden', 'true'); document.body.style.overflow = '';
  }

  /* ============================================================
     quick view
     ============================================================ */
  async function quickView(slug) {
    const d = document.createElement('dialog');
    d.className = 'quick-dialog';
    document.body.append(d);
    mount(d, html`<div class="skel"></div>`);
    d.showModal();
    d.addEventListener('close', () => d.remove());
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    try {
      const { product: p } = await api(`/products/${encodeURIComponent(slug)}`);
      remember([p]);
      mount(d, html`<button class="quick-close" type="button" aria-label="Close">✕</button>
        <div class="pdp">
          <div class="pdp-gallery"><div class="pdp-stage stage-dark" data-reel-host>${reel(p, { eager: true })}</div></div>
          <div class="pdp-info">
            <div class="eyebrow">${p.category?.name || ''}</div>
            <h2>${p.name}</h2>
            ${priceHTML(p.pricing, true)}
            ${stockHTML(p.stock)}
            <p class="muted">${p.description.slice(0, 220)}${p.description.length > 220 ? '…' : ''}</p>
            <div class="buy-row">
              ${p.stock.status !== 'out' ? html`<button class="btn btn-primary btn-lg" type="button" data-qv-add>Add to cart</button>` : ''}
              <a class="btn btn-ghost-dark btn-lg" href="/product/${p.slug}" data-link data-qv-close>Full details</a>
            </div>
          </div>
        </div>`);
      wire(d);
      $('.quick-close', d).addEventListener('click', () => d.close());
      $('[data-qv-add]', d)?.addEventListener('click', (e) => { addToCart(p, 1, e.currentTarget); d.close(); });
      $('[data-qv-close]', d).addEventListener('click', () => d.close());
    } catch (err) { d.close(); toast(err.message, { type: 'error' }); }
  }

  /* global delegation for cards anywhere on the page */
  document.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]');
    if (add) { e.preventDefault(); addToCart(productIndex.get(Number(add.dataset.add)), 1, add); return; }
    const wish = e.target.closest('[data-wish]');
    if (wish) {
      e.preventDefault();
      const id = Number(wish.dataset.wish);
      const on = !state.wish.includes(id);
      state.wish = on ? [...state.wish, id] : state.wish.filter((x) => x !== id);
      saveWish();
      $$(`[data-wish="${id}"]`).forEach((b) => { b.classList.toggle('on', on); b.classList.add('pop'); b.textContent = on ? '♥' : '♡'; b.setAttribute('aria-pressed', String(on)); });
      toast(on ? 'Saved to your wishlist ♥' : 'Removed from wishlist', on ? { action: 'View', onAction: () => go('/account/wishlist') } : {});
      return;
    }
    const qv = e.target.closest('[data-quick]');
    if (qv) { e.preventDefault(); quickView(qv.dataset.quick); return; }
    const dh = e.target.closest('[data-demo-host]');
    if (dh && e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openVideo(productIndex.get(Number(dh.dataset.demoHost))); }
  });

  /* ripple feedback on every button press */
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.btn'); if (!b || b.disabled || NPI.prefersReducedMotion()) return;
    const r = b.getBoundingClientRect(); const s = Math.max(r.width, r.height);
    const span = document.createElement('span'); span.className = 'ripple';
    span.style.width = span.style.height = `${s}px`;
    span.style.left = `${e.clientX - r.left - s / 2}px`; span.style.top = `${e.clientY - r.top - s / 2}px`;
    b.append(span); setTimeout(() => span.remove(), 600);
  });

  /* ============================================================
     router
     ============================================================ */
  const routes = [];
  const route = (re, fn) => routes.push({ re, fn });

  /** Smooth change between pages where the browser supports it. A slow
      network never freezes the screen: after 700 ms the new page simply
      appears when its data arrives. */
  function transition(run) {
    if (!document.startViewTransition || NPI.prefersReducedMotion()) { run(); return; }
    const t = document.startViewTransition(() => Promise.race([run(), new Promise((r) => setTimeout(r, 700))]));
    t.finished.finally(() => $$('[data-vt]').forEach((el) => { el.style.viewTransitionName = ''; el.removeAttribute('data-vt'); }));
  }
  function go(path, { replace = false } = {}) {
    if (path === location.pathname + location.search) { render(); return; }
    history[replace ? 'replaceState' : 'pushState']({}, '', path);
    transition(render);
  }

  /* Product pages load before the click: data is fetched when a finger or
     pointer rests on a product link. */
  const prefetched = new Map();
  function productData(slug) {
    const hit = prefetched.get(slug);
    if (hit && Date.now() - hit.at < 30_000) return hit.promise;
    const promise = api(`/products/${encodeURIComponent(slug)}`);
    promise.catch(() => prefetched.delete(slug));
    prefetched.set(slug, { at: Date.now(), promise });
    return promise;
  }
  const warm = (e) => {
    const a = e.target.closest?.('a[href^="/product/"]');
    const m = a?.getAttribute('href').match(/^\/product\/([a-z0-9-]+)$/);
    if (m && navigator.connection?.saveData !== true) productData(m[1]);
  };
  document.addEventListener('pointerover', warm, { passive: true });
  document.addEventListener('touchstart', warm, { passive: true });

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (a.target === '_blank' || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.pathname.startsWith('/admin') || url.pathname.startsWith('/uploads') || url.pathname.startsWith('/api')) return;
    e.preventDefault();
    closeDrawer(); $('#mainNav').classList.remove('open');
    // The product photo flies from the card into the product page.
    const img = url.pathname.startsWith('/product/') && a.closest('.card')?.querySelector('.reel-img.is-on, img');
    if (img && document.startViewTransition) { img.style.viewTransitionName = 'product-hero'; img.setAttribute('data-vt', ''); }
    go(url.pathname + url.search);
  });
  window.addEventListener('popstate', render);

  async function render() {
    stopPreview(); document.querySelector('dialog.demo-modal')?.close();
    state.cleanup.forEach((f) => { try { f(); } catch { /* ignore */ } });
    state.cleanup = [];
    document.body.classList.remove('has-sticky-buy');
    $('#stickyBuy').classList.remove('show');
    const path = location.pathname.replace(/\/+$/, '') || '/';
    const query = new URLSearchParams(location.search);
    $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === path || (path.startsWith('/product') && a.dataset.nav === 'shop')));
    const app = $('#app');
    for (const r of routes) {
      const m = path.match(r.re);
      if (m) {
        try { await r.fn(app, m.slice(1).map(decodeURIComponent), query); }
        catch (err) {
          if (err.status === 401) { go(`/login?next=${encodeURIComponent(location.pathname)}`, { replace: true }); return; }
          mount(app, html`<section class="section"><div class="wrap"><div class="empty"><div class="no-photo">🔧</div><h3>${err.status === 404 ? 'Not found' : 'Something went wrong'}</h3><p class="muted">${err.message}</p><a class="btn btn-primary" href="/shop" data-link>Back to shop</a></div></div></section>`);
        }
        app.classList.remove('page-enter'); void app.offsetWidth; app.classList.add('page-enter');
        wire(app);
        return;
      }
    }
  }
  const noun = () => state.store?.settings.product_noun || 'products';
  const setTitle = (t) => {
    const name = state.store?.settings.store_name || 'Shop';
    document.title = t ? `${t} · ${name}` : `${name}${state.store?.settings.tagline ? `: ${state.store.settings.tagline}` : ''}`;
  };
  const scrollTop = () => window.scrollTo({ top: 0, behavior: 'auto' });

  /* ============================================================
     PAGES
     ============================================================ */

  /* ---------------- HOME ---------------- */
  route(/^\/$/, async (app) => {
    setTitle(''); scrollTop();
    const S = state.store.settings;
    const words = S.hero_title.split(' ');
    const live = state.store.promotions.filter((p) => p.live);
    const upcoming = state.store.promotions.filter((p) => !p.live && p.startsInSec !== null);
    const cats = state.store.categories;

    mount(app, html`
      <section class="hero">
        <div class="wrap hero-grid">
          <div>
            <div class="hero-eyebrow eyebrow">Wholesale &amp; retail · ${S.tagline}</div>
            <h1>${words.map((w, i) => html`<span class="word ${i === words.length - 1 ? 'accent' : ''}" data-delay="${i * 90}">${w}</span> `)}</h1>
            <p class="lede">${S.hero_text}</p>
            <div class="hero-ctas">
              <a href="/shop" data-link class="btn btn-primary btn-lg">Shop all ${S.product_noun || 'products'} →</a>
              <a href="/lab" data-link class="btn btn-ghost btn-lg" data-feature="lab">▶ Try the Tool Lab</a>
            </div>
            <div class="hero-stats">
              <div class="hero-stat"><strong data-count="${state.store.stats.skus}">0</strong><span>${noun()} in stock</span></div>
              <div class="hero-stat"><strong data-count="${cats.length}">0</strong><span>Categories</span></div>
              <div class="hero-stat"><strong>24h</strong><span>Quote turnaround</span></div>
            </div>
          </div>
          <div class="showcase" id="showcase" aria-label="Featured products">
            <div class="showcase-glow"></div><div class="showcase-ring"></div><div class="showcase-floor"></div>
            <a class="showcase-main stage-dark" id="scMain" href="/shop" data-link data-reel-host></a>
            <div class="showcase-caption" id="scCap"></div>
            <div id="scThumbs"></div>
          </div>
        </div>
      </section>
      <div class="trustbar"><div class="wrap trust-grid">
        <div class="trust-item"><div class="ti-icon">🛡</div><div><b>Genuine ${noun()}</b><span>Sourced direct, warranty backed</span></div></div>
        <div class="trust-item"><div class="ti-icon">🚚</div><div><b>Fast delivery</b><span>${Number(S.free_delivery_over) ? `Free over ${money(S.free_delivery_over)}` : 'Nationwide shipping'}</span></div></div>
        <div class="trust-item"><div class="ti-icon">💵</div><div><b>Cash on delivery</b><span>Pay when it arrives</span></div></div>
        <div class="trust-item"><div class="ti-icon">📦</div><div><b>Bulk pricing</b><span>Automatic volume discounts</span></div></div>
      </div></div>
      <div id="homeDeals"></div>
      <section class="section reveal"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">Shop by category</div><h2>Pick your tool type.</h2></div><p>Every category, every size. Tap a category to see what's in stock.</p></div>
        <div class="cat-strip stagger">${cats.map((c, i) => html`<a class="cat-card" href="/shop?category=${c.slug}" data-link data-delay="${i * 60}">
          <div class="cat-name">${c.name}</div><div class="cat-img">${photo(c.image, c.name)}</div><div class="cat-count">${c.count} tool${c.count === 1 ? '' : 's'}</div><div class="cat-bar"></div></a>`)}</div>
      </div></section>
      <section class="section section-white reveal" id="homeFeatured" hidden><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">Featured ${noun()}</div><h2>In the spotlight.</h2></div><p>Our pick of the week. Hover a picture for a closer look.</p></div>
        <div class="feature-grid" id="featuredGrid"></div>
      </div></section>
      <section class="section-tight reveal" data-feature="finder"><div class="wrap"><div class="finder-cta">
        <div><div class="eyebrow">🧭 Tool Finder</div><h2>Not sure which tool you need?</h2><p>Tell us the job. We'll match the right tools and show each one working.</p>
          <div class="jobs-mini">${JOBS.slice(0, 6).map((j) => html`<a href="/finder?job=${j.key}" data-link>${j.icon} ${j.title}</a>`)}</div></div>
        <a class="btn btn-primary btn-lg" href="/finder" data-link>Find my tool →</a></div></div></section>
      <section class="section section-dark reveal" data-feature="lab"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">The Tool Lab</div><h2>Try before you buy.</h2></div><p>Feel how each tool works with real-feel simulations. Tighten a bolt, drive a nail, read a level.</p></div>
        <div class="lab-tabs" id="homeLabTabs">${['torque', 'hammer', 'level', 'tape'].map((k, i) => html`<button class="lab-tab ${i === 0 ? 'active' : ''}" type="button" data-sim="${k}">${ICON(NPI_SIMS.META[k].icon)} ${NPI_SIMS.META[k].title}</button>`)}</div>
        <div class="lab-layout"><div id="homeSim"></div>
          <div class="lab-side"><h3 id="homeSimTitle"></h3><p class="lesson" id="homeSimLesson"></p><a class="btn btn-primary btn-block" href="/lab" data-link>Open the full Tool Lab →</a></div></div>
      </div></section>
      <section class="section reveal"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">Most popular</div><h2>Trusted on the job.</h2></div>
          <div class="rail-arrows"><button type="button" class="rail-btn" data-rail="-1" aria-label="Scroll left">‹</button><button type="button" class="rail-btn" data-rail="1" aria-label="Scroll right">›</button><a class="btn btn-dark" href="/shop?sort=popular" data-link>See all →</a></div></div>
        <div class="seg rail-tabs" id="popTabs" role="tablist" aria-label="Popular in"></div>
        <div class="rail" id="popularGrid" tabindex="0" aria-label="Popular products, scroll sideways">${Array.from({ length: 4 }, () => html`<div class="skel skel-card"></div>`)}</div>
      </div></section>
      <div id="recentWrap"></div>
      <section class="section section-dark reveal"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">Why ${S.store_name}</div><h2>One supplier. Both ends of the shelf.</h2></div></div>
        <div class="why-grid">
          <div class="why"><div class="why-icon">🎯</div><h3>Precision engineered</h3><p>Tips, jaws and blades made to tight tolerances, so they grip and don't slip.</p></div>
          <div class="why"><div class="why-icon">🏗</div><h3>Job-site tough</h3><p>Shock-absorbing handles and hardened steel, built for daily abuse.</p></div>
          <div class="why"><div class="why-icon">📈</div><h3>Wholesale ready</h3><p>Volume discounts apply automatically in your cart, and quotes come within 24 hours.</p></div>
          <div class="why"><div class="why-icon">🤝</div><h3>Real people</h3><p>Call, WhatsApp or email, and talk to someone who knows tools.</p></div>
        </div>
      </div></section>
      <section class="section reveal"><div class="wrap center">
        <div class="eyebrow">Wholesale enquiries</div>
        <h2>Buying for a business?</h2>
        <p class="muted">Tell us your volumes and we'll reply within one business day with tiered pricing.</p><br>
        <a class="btn btn-primary btn-lg" href="/contact" data-link>Request a trade quote</a>
      </div></section>`);

    $$('.word', app).forEach((w) => { w.style.animationDelay = `${w.dataset.delay}ms`; });

    // home tool lab teaser
    let destroySim = null;
    const showSim = (k) => {
      destroySim?.();
      destroySim = NPI_SIMS.mount($('#homeSim'), k);
      $('#homeSimTitle').textContent = NPI_SIMS.META[k].title;
      $('#homeSimLesson').textContent = NPI_SIMS.META[k].lesson;
      $$('#homeLabTabs .lab-tab').forEach((t) => t.classList.toggle('active', t.dataset.sim === k));
    };
    $('#homeLabTabs').addEventListener('click', (e) => { const t = e.target.closest('[data-sim]'); if (t) showSim(t.dataset.sim); });
    showSim('torque');
    state.cleanup.push(() => destroySim?.());

    // data-driven sections
    const [all, popular] = await Promise.all([api('/products?sort=featured'), api('/products?sort=popular&limit=8')]);
    remember(all.products); remember(popular.products);

    const dealsEl = $('#homeDeals');
    if (live.length) {
      const promo = live[0];
      const inDeal = all.products.filter((p) => p.pricing.promoId === promo.id);
      const onSale = inDeal.length ? inDeal : all.products.filter((p) => p.pricing.onSale);
      mount(dealsEl, dealSection(promo, onSale.slice(0, 8)));
    } else if (upcoming.length) {
      const nx = upcoming[0];
      mount(dealsEl, html`<section class="section-tight"><div class="wrap"><div class="upcoming-strip">
        <div><div class="deal-badge">⏳ Coming up</div><h3>${nx.name}: ${nx.discount_type === 'percent' ? `${nx.value}% off` : `${money(nx.value)} off`}</h3>
        <p>${dealScopeText(nx)}. Set a reminder: the clock is ticking.</p></div>
        <div class="center"><div class="countdown-label">Starts in</div><div class="cd-big" data-countdown="${nx.startsInSec}" data-done="LIVE!"></div></div>
        <a class="btn btn-primary" href="/deals" data-link>Preview deals</a></div></div></section>`);
    }
    const saleOnly = !live.length && all.products.filter((p) => p.pricing.onSale);
    if (saleOnly && saleOnly.length) {
      dealsEl.insertAdjacentHTML('beforeend', html`<section class="section-tight"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">On sale now</div><h2>Price drops.</h2></div><a class="btn btn-dark btn-sm" href="/deals" data-link>All deals →</a></div>
        <div class="grid">${saleOnly.slice(0, 4).map(productCard)}</div></div></section>`.s);
    }
    wire(dealsEl);

    const featured = all.products.filter((p) => p.featured).slice(0, 4);
    if (featured.length) {
      $('#homeFeatured').hidden = false;
      mount($('#featuredGrid'), html`${featured.map((p) => html`<div class="feat-card">
        <a class="feat-stage stage-dark card-media" href="/product/${p.slug}" data-demo-host="${p.id}" aria-label="Watch ${p.name} in action">${reel(p)}<span class="play-hint">▶ Watch it work</span></a>
        <div class="feat-info">
          <div class="card-cat">${p.category?.name || ''}</div><h3>${p.name}</h3>
          ${priceHTML(p.pricing)}
          <ul class="spec-mini">${p.specs.slice(0, 3).map((s) => html`<li><span>${s.label}</span><span>${s.value}</span></li>`)}</ul>
          <div class="card-actions">
            ${p.stock.status !== 'out' ? html`<button class="btn btn-primary btn-sm" type="button" data-add="${p.id}">Add to cart</button>` : ''}
            <a class="btn btn-ghost btn-sm" href="/product/${p.slug}" data-link>Details</a>
          </div>
        </div></div>`)}`);
      wire($('#featuredGrid'));
    }
    // hero showcase: real products on a turntable, each playing its clip
    const showList = (all.products.filter((p) => p.featured && p.images.length).length >= 4
      ? all.products.filter((p) => p.featured && p.images.length) : all.products.filter((p) => p.images.length)).slice(0, 8);
    if (showList.length) {
      mount($('#scThumbs'), html`${showList.map((p, i) => {
        const a = ((i + 0.5) / showList.length) * Math.PI * 2 - Math.PI / 2;
        return html`<button class="showcase-thumb" type="button" data-sc="${i}" data-x="${(50 + Math.cos(a) * 43 - 6.5).toFixed(2)}" data-y="${(50 + Math.sin(a) * 43 - 6.5).toFixed(2)}" aria-label="Show ${p.name}"><img src="${p.images[0]}" alt=""></button>`;
      })}`);
      $$('.showcase-thumb', app).forEach((t) => { t.style.left = `${t.dataset.x}%`; t.style.top = `${t.dataset.y}%`; });
      let cur = -1;
      const show = (i) => {
        cur = (i + showList.length) % showList.length;
        const p = showList[cur];
        const main = $('#scMain');
        stopReel(main.querySelector('.reel'));
        main.href = `/product/${p.slug}`;
        mount(main, reel(p, { eager: true, tag: '▶ Live' }));
        mount($('#scCap'), html`<b>${p.name}</b><span>${money(p.pricing.price)}${p.pricing.onSale ? ` · −${p.pricing.savePercent}%` : ''}</span>`);
        $$('.showcase-thumb', app).forEach((t) => t.classList.toggle('active', Number(t.dataset.sc) === cur));
        playReel(main.querySelector('.reel'));
      };
      let auto = setInterval(() => show(cur + 1), FRAME_MS * 3);
      $('#scThumbs').addEventListener('click', (e) => {
        const t = e.target.closest('[data-sc]'); if (!t) return;
        clearInterval(auto); show(Number(t.dataset.sc)); auto = setInterval(() => show(cur + 1), FRAME_MS * 3);
      });
      state.cleanup.push(() => clearInterval(auto));
      show(0);
    }

    let pop = popular.products.filter((p) => p.sold > 0);
    if (pop.length < 8) {
      // not enough sales yet: show one strong product from each category instead of 8 of the same kind
      const seen = new Set(pop.map((p) => p.id));
      const byCat = new Map();
      for (const p of all.products) { if (seen.has(p.id) || !p.images.length) continue; const k = p.category?.id; if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(p); }
      const lanes = [...byCat.values()];
      for (let r = 0; pop.length < 8 && lanes.some((l) => l[r]); r++) for (const l of lanes) { if (l[r] && pop.length < 8) pop.push(l[r]); }
    }
    // Popular, as a sideways rail with a tab per category.
    const railCats = [...new Map(all.products.filter((p) => p.category).map((p) => [p.category.id, p.category])).values()].slice(0, 6);
    const drawRail = (catId) => {
      const list = catId ? all.products.filter((p) => p.category?.id === catId && p.stock.status !== 'out').sort((a, b) => b.sold - a.sold).slice(0, 10) : pop.slice(0, 10);
      const rail = $('#popularGrid'); if (!rail) return;
      morph(() => { mount(rail, html`${list.map(productCard)}`); rail.scrollLeft = 0; wire(rail); });
    };
    mount($('#popTabs'), html`<button type="button" role="tab" data-rc="" aria-selected="true">All</button>${railCats.map((c) => html`<button type="button" role="tab" data-rc="${c.id}" aria-selected="false">${c.name}</button>`)}`);
    $('#popTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-rc]'); if (!b) return;
      $$('[data-rc]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      drawRail(b.dataset.rc ? Number(b.dataset.rc) : 0);
    });
    $$('[data-rail]', app).forEach((b) => b.addEventListener('click', () => {
      const rail = $('#popularGrid');
      rail.scrollBy({ left: Number(b.dataset.rail) * rail.clientWidth * 0.8, behavior: NPI.prefersReducedMotion() ? 'auto' : 'smooth' });
    }));
    // Drag with the mouse to scroll, like on a phone.
    const railEl = $('#popularGrid');
    let dragX = null; let startLeft = 0; let moved = false;
    railEl.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') return; dragX = e.clientX; startLeft = railEl.scrollLeft; moved = false; });
    railEl.addEventListener('pointermove', (e) => { if (dragX === null) return; const dx = e.clientX - dragX; if (Math.abs(dx) > 5) { moved = true; railEl.classList.add('dragging'); } railEl.scrollLeft = startLeft - dx; });
    const endDrag = () => { dragX = null; railEl.classList.remove('dragging'); };
    railEl.addEventListener('pointerup', endDrag); railEl.addEventListener('pointerleave', endDrag);
    railEl.addEventListener('click', (e) => { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } }, true);
    drawRail(0);

    const recent = state.recent.map((id) => all.products.find((p) => p.id === id)).filter(Boolean).slice(0, 4);
    if (recent.length) {
      mount($('#recentWrap'), html`<section class="section section-white"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">Pick up where you left off</div><h2>Recently viewed.</h2></div></div>
        <div class="grid">${recent.map(productCard)}</div></div></section>`);
      wire($('#recentWrap'));
    }
  });

  function dealScopeText(p) {
    const cat = p.scope === 'category' ? state.store.categories.find((c) => c.id === p.category_id)?.name : null;
    const scope = p.scope === 'all' ? 'Storewide' : p.scope === 'category' ? `All ${cat || 'category'} tools` : 'Selected tools';
    const days = p.days_of_week ? p.days_of_week.split(',').map((d) => NPI.DAYS[Number(d)]).join(', ') : '';
    return `${scope}${days ? ` · every ${days}` : ''}`;
  }

  function dealSection(promo, products) {
    return html`<section class="deal-hero theme-${promo.theme}"><div class="pattern"></div><div class="wrap">
      <div class="deal-head">
        <div><div class="deal-badge"><span class="live-dot"></span> Live now · ${promo.badge || promo.name}</div>
          <h2>${promo.name}: ${promo.discount_type === 'percent' ? `${promo.value}% off` : `${money(promo.value)} off`}</h2>
          <p>${dealScopeText(promo)}. Prices go back up when the timer hits zero.</p></div>
        <div><div class="countdown-label">Ends in</div><div class="countdown"><div class="cd-big" data-countdown="${promo.endsInSec}" data-done="ENDED"></div></div></div>
      </div>
      <div class="deal-rail">${products.map(productCard)}</div>
    </div></section>`;
  }

  /* ---------------- SHOP ---------------- */
  /* Whole catalogue, kept for a minute so filters answer instantly. */
  async function catalog() {
    if (state.catalog && Date.now() - state.catalog.at < 60_000) return state.catalog.products;
    const { products } = await api('/products?limit=200');
    state.catalog = { at: Date.now(), products: remember(products) };
    return products;
  }
  const SORTS = {
    featured: (a, b) => (b.featured - a.featured) || (b.pricing.onSale - a.pricing.onSale) || (b.sold - a.sold),
    popular: (a, b) => b.sold - a.sold,
    discount: (a, b) => b.pricing.savePercent - a.pricing.savePercent,
    price_asc: (a, b) => a.pricing.price - b.pricing.price,
    price_desc: (a, b) => b.pricing.price - a.pricing.price,
    newest: (a, b) => b.createdAt - a.createdAt,
    name: (a, b) => a.name.localeCompare(b.name)
  };
  const SORT_NAMES = [['featured', 'Recommended'], ['popular', 'Best selling'], ['discount', 'Biggest discount'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['newest', 'Newest'], ['name', 'Name A–Z']];
  const PAGE = 24;
  /** Animate a change of the grid (cards slide to their new places). */
  function morph(update) {
    if (document.startViewTransition && !NPI.prefersReducedMotion()) document.startViewTransition(update);
    else update();
  }

  route(/^\/shop$/, async (app, _m, query) => {
    const cats = state.store.categories;
    const f = {
      category: query.get('category') || '', q: query.get('q') || '', sort: SORTS[query.get('sort')] ? query.get('sort') : 'featured',
      onSale: query.get('sale') === '1', inStock: query.get('stock') === '1',
      min: Number(query.get('min')) || 0, max: Number(query.get('max')) || 0
    };
    scrollTop();
    $('#searchInput').value = f.q;
    mount(app, html`
      <div class="page-head"><div class="wrap">
        <div class="crumbs" id="shopCrumbs"></div>
        <h1 id="shopTitle"></h1>
        <p id="shopLede"></p>
      </div></div>
      <section class="section-tight"><div class="wrap shop-layout">
        <aside class="filters" id="filters" aria-label="Filters">
          <div class="filters-head"><h3>Filters</h3><button class="drawer-close" type="button" id="filtersClose" aria-label="Close filters">✕</button></div>
          <div class="filter-group"><h4>Category</h4><div class="filter-list" id="catList"></div></div>
          <div class="filter-group"><h4>Price</h4>
            <div class="range" id="priceRange">
              <input type="range" id="pMin" aria-label="Lowest price" step="1">
              <input type="range" id="pMax" aria-label="Highest price" step="1">
            </div>
            <div class="range-values"><span id="pMinTxt"></span><span id="pMaxTxt"></span></div>
          </div>
          <div class="filter-group"><h4>Show only</h4><div class="filter-list">
            <label class="toggle"><input type="checkbox" id="fSale" ${f.onSale ? 'checked' : ''}> On sale 🏷</label>
            <label class="toggle"><input type="checkbox" id="fStock" ${f.inStock ? 'checked' : ''}> In stock</label>
          </div></div>
          <button class="btn btn-primary btn-block filters-done" type="button" id="filtersDone">Show results</button>
        </aside>
        <div>
          <div class="shop-toolbar">
            <button class="btn btn-ghost-dark btn-sm filters-open" type="button" id="filtersOpen" aria-controls="filters">⚙ Filters <span class="chip-count" id="fCount" hidden></span></button>
            <label class="within"><span class="sr-only">Search in these results</span><input type="search" id="fQ" placeholder="Search in results…" maxlength="80" value="${f.q}"></label>
            <span class="count" id="shopCount" aria-live="polite">Loading…</span>
            <label><span class="sr-only">Sort by</span><select class="select" id="fSort">
              ${SORT_NAMES.map(([v, l]) => html`<option value="${v}" ${f.sort === v ? 'selected' : ''}>${l}</option>`)}
            </select></label>
            <div class="density" role="group" aria-label="Card size">
              <button type="button" data-density="roomy" aria-pressed="true" title="Big cards">▦</button>
              <button type="button" data-density="compact" aria-pressed="false" title="More per row">▤</button>
            </div>
          </div>
          <div class="active-filters" id="activeFilters"></div>
          <div class="grid" id="shopGrid">${Array.from({ length: 6 }, () => html`<div class="skel skel-card"></div>`)}</div>
          <div class="load-more" id="loadMore" hidden><button class="btn btn-ghost-dark" type="button" id="moreBtn">Show more</button></div>
          <div id="shopRecent"></div>
        </div>
      </div></section>
      <div class="drawer-backdrop" id="filtersBackdrop"></div>`);

    const all = await catalog();
    const prices = all.map((p) => p.pricing.price);
    const lo = Math.floor(Math.min(...prices, 0) / 100) * 100;
    const hi = Math.ceil(Math.max(...prices, 100) / 100) * 100;
    const pMin = $('#pMin'); const pMax = $('#pMax');
    for (const r of [pMin, pMax]) { r.min = String(lo); r.max = String(hi); r.step = String(Math.max(100, Math.round((hi - lo) / 100 / 100) * 100)); }
    pMin.value = String(f.min || lo); pMax.value = String(f.max || hi);
    let shown = PAGE;

    const matches = (p, ignore = '') => {
      if (ignore !== 'category' && f.category && p.category?.slug !== f.category) return false;
      if (f.onSale && !p.pricing.onSale) return false;
      if (f.inStock && p.stock.status === 'out') return false;
      if (f.min && p.pricing.price < f.min) return false;
      if (f.max && p.pricing.price > f.max) return false;
      if (f.q) {
        const hay = `${p.name} ${p.sku} ${p.category?.name || ''} ${p.description} ${p.uses.join(' ')}`.toLowerCase();
        if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t))) return false;
      }
      return true;
    };
    const syncUrl = () => {
      const p = new URLSearchParams();
      if (f.category) p.set('category', f.category); if (f.q) p.set('q', f.q);
      if (f.sort !== 'featured') p.set('sort', f.sort); if (f.onSale) p.set('sale', '1'); if (f.inStock) p.set('stock', '1');
      if (f.min) p.set('min', String(f.min)); if (f.max) p.set('max', String(f.max));
      const s = p.toString();
      history.replaceState({}, '', `/shop${s ? `?${s}` : ''}`);
    };
    const draw = ({ animate = true, keepCount = false } = {}) => {
      if (!keepCount) shown = PAGE;
      const cat = cats.find((c) => c.slug === f.category);
      setTitle(cat ? cat.name : f.q ? `Search: ${f.q}` : 'Shop');
      mount($('#shopCrumbs'), html`<a href="/" data-link>Home</a> / <a href="/shop" data-link>Shop</a>${cat ? html` / ${cat.name}` : ''}`);
      $('#shopTitle').textContent = cat ? cat.name : f.q ? `Results for “${f.q}”` : `All ${noun()}`;
      $('#shopLede').textContent = cat ? `Browse our ${cat.name.toLowerCase()}. Tap ♡ to save anything for later.` : `Everything we carry. Filters update the list instantly.`;
      // Category counts follow the other filters, so empty choices are obvious.
      const countIn = (slug) => all.filter((p) => matches(p, 'category') && (!slug || p.category?.slug === slug)).length;
      mount($('#catList'), html`<button type="button" class="chip ${!f.category ? 'active' : ''}" data-cat="" aria-pressed="${!f.category}">All ${noun()} <span class="chip-count">${countIn('')}</span></button>
        ${cats.map((c) => { const n = countIn(c.slug); return html`<button type="button" class="chip ${f.category === c.slug ? 'active' : ''} ${n ? '' : 'is-empty'}" data-cat="${c.slug}" aria-pressed="${f.category === c.slug}">${c.name} <span class="chip-count">${n}</span></button>`; })}`);
      $('#pMinTxt').textContent = money(Number(pMin.value)); $('#pMaxTxt').textContent = money(Number(pMax.value));
      $('#priceRange').style.setProperty('--a', `${((Number(pMin.value) - lo) / (hi - lo || 1)) * 100}%`);
      $('#priceRange').style.setProperty('--b', `${((Number(pMax.value) - lo) / (hi - lo || 1)) * 100}%`);

      const list = all.filter((p) => matches(p)).sort(SORTS[f.sort]);
      list.sort((a, b) => (a.stock.status === 'out') - (b.stock.status === 'out'));
      const pills = [
        cat && ['category', `Category: ${cat.name}`],
        f.q && ['q', `“${f.q}”`],
        f.onSale && ['onSale', 'On sale'],
        f.inStock && ['inStock', 'In stock'],
        (f.min || f.max) && ['price', `${money(f.min || lo)} – ${money(f.max || hi)}`]
      ].filter(Boolean);
      mount($('#activeFilters'), pills.length ? html`${pills.map(([k, label]) => html`<button type="button" class="pill-x" data-clear="${k}" aria-label="Remove filter ${label}">${label} <span aria-hidden="true">✕</span></button>`)}<button type="button" class="link-btn" data-clear="all">Clear all</button>` : html``);
      $('#fCount').hidden = !pills.length; $('#fCount').textContent = String(pills.length);
      $('#shopCount').textContent = `${list.length} ${list.length === 1 ? 'item' : 'items'}`;
      const update = () => {
        mount($('#shopGrid'), list.length ? html`${list.slice(0, shown).map(productCard)}`
          : html`<div class="empty"><div class="no-photo">🔍</div><h3>Nothing matches</h3><p class="muted">Try another category, a wider price, or clear the filters.</p><button class="btn btn-primary" type="button" data-clear="all">Clear filters</button></div>`);
        $('#loadMore').hidden = list.length <= shown;
        if (list.length > shown) $('#moreBtn').textContent = `Show more (${list.length - shown} left)`;
        wire($('#shopGrid'));
      };
      if (animate) morph(update); else update();
      syncUrl();
    };

    // Filters change the list in place: no page reload, no jump to the top.
    $('#catList').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { f.category = b.dataset.cat; draw(); } });
    $('#fSale').addEventListener('change', (e) => { f.onSale = e.target.checked; draw(); });
    $('#fStock').addEventListener('change', (e) => { f.inStock = e.target.checked; draw(); });
    $('#fSort').addEventListener('change', (e) => { f.sort = e.target.value; draw(); });
    let qTimer = null;
    $('#fQ').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { f.q = e.target.value.trim(); $('#searchInput').value = f.q; draw({ animate: false }); }, 180); });
    let rTimer = null;
    const onRange = (e) => {
      let a = Number(pMin.value); let b = Number(pMax.value);
      if (a > b) { if (e.target === pMin) { a = b; pMin.value = String(a); } else { b = a; pMax.value = String(b); } }
      f.min = a > lo ? a : 0; f.max = b < hi ? b : 0;
      clearTimeout(rTimer); rTimer = setTimeout(() => draw({ animate: false }), 120);
      $('#pMinTxt').textContent = money(a); $('#pMaxTxt').textContent = money(b);
    };
    pMin.addEventListener('input', onRange); pMax.addEventListener('input', onRange);
    const onClear = (e) => {
      const c = e.target.closest('[data-clear]'); if (!c) return;
      const k = c.dataset.clear;
      if (k === 'all' || k === 'category') f.category = '';
      if (k === 'all' || k === 'q') { f.q = ''; $('#fQ').value = ''; $('#searchInput').value = ''; }
      if (k === 'all' || k === 'onSale') { f.onSale = false; $('#fSale').checked = false; }
      if (k === 'all' || k === 'inStock') { f.inStock = false; $('#fStock').checked = false; }
      if (k === 'all' || k === 'price') { f.min = 0; f.max = 0; pMin.value = String(lo); pMax.value = String(hi); }
      draw();
    };
    app.addEventListener('click', onClear);
    state.cleanup.push(() => app.removeEventListener('click', onClear));
    // Card size, remembered on this device.
    const setDensity = (d) => {
      $('#shopGrid').classList.toggle('compact', d === 'compact');
      $$('[data-density]', app).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.density === d)));
      NPI.store.set('npi_density', d);
    };
    $$('[data-density]', app).forEach((b) => b.addEventListener('click', () => setDensity(b.dataset.density)));
    setDensity(NPI.store.get('npi_density', 'roomy'));
    // More cards: button, or by itself when the end of the list comes into view.
    const more = () => { shown += PAGE; draw({ animate: false, keepCount: true }); };
    $('#moreBtn').addEventListener('click', more);
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting) && !$('#loadMore').hidden) more(); }, { rootMargin: '400px' });
      io.observe($('#loadMore'));
      state.cleanup.push(() => io.disconnect());
    }
    // Filters as a sheet on phones.
    const sheet = (open) => {
      $('#filters').classList.toggle('open', open); $('#filtersBackdrop').classList.toggle('open', open);
      $('#filtersOpen').setAttribute('aria-expanded', String(open));
      document.body.classList.toggle('no-scroll', open);
      if (open) $('#filtersClose').focus(); else $('#filtersOpen').focus();
    };
    $('#filtersOpen').addEventListener('click', () => sheet(true));
    for (const id of ['#filtersClose', '#filtersDone', '#filtersBackdrop']) $(id).addEventListener('click', () => sheet(false));
    const esc = (e) => { if (e.key === 'Escape' && $('#filters')?.classList.contains('open')) sheet(false); };
    document.addEventListener('keydown', esc);
    state.cleanup.push(() => { document.removeEventListener('keydown', esc); document.body.classList.remove('no-scroll'); });

    draw({ animate: false });
    // Recently viewed, to get back quickly.
    const recent = state.recent.map((id) => all.find((p) => p.id === id)).filter(Boolean).slice(0, 4);
    if (recent.length) {
      mount($('#shopRecent'), html`<div class="section-head recent-head"><div><div class="eyebrow">Recently viewed</div><h2>Pick up where you left off</h2></div></div><div class="grid">${recent.map(productCard)}</div>`);
      wire($('#shopRecent'));
    }
  });

  /* ---------------- DEALS ---------------- */
  route(/^\/deals$/, async (app) => {
    setTitle('Deals & Jumma Offers'); scrollTop();
    const { products } = await api('/products?sort=discount');
    remember(products);
    const promos = state.store.promotions;
    const live = promos.filter((p) => p.live);
    const upcoming = promos.filter((p) => !p.live && p.startsInSec !== null);
    const onSale = products.filter((p) => p.pricing.onSale);
    const previews = (promo) => products.filter((p) => p.pricing.upcoming && p.pricing.upcoming.name === promo.name);
    mount(app, html`
      <div class="page-head"><div class="wrap"><div class="eyebrow">Deals</div><h1>Save on serious tools.</h1>
        <p>Live deals, weekly Jumma specials and price drops, all in one place. Deal prices are applied automatically at checkout.</p></div></div>
      ${live.map((promo) => dealSection(promo, products.filter((p) => p.pricing.promoId === promo.id)))}
      ${upcoming.length ? html`<section class="section-tight"><div class="wrap">${upcoming.map((nx) => html`
        <div class="upcoming-strip reveal"><div><div class="deal-badge">⏳ Coming up</div>
          <h3>${nx.name}: ${nx.discount_type === 'percent' ? `${nx.value}% off` : `${money(nx.value)} off`}</h3><p>${dealScopeText(nx)}</p></div>
          <div class="center"><div class="countdown-label">Starts in</div><div class="cd-big" data-countdown="${nx.startsInSec}" data-done="LIVE!"></div></div></div>
        ${previews(nx).length ? html`<br><div class="grid">${previews(nx).slice(0, 8).map(productCard)}</div>` : ''}<br>`)}</div></section>` : ''}
      <section class="section"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">Price drops</div><h2>Everything on sale.</h2></div>
          ${onSale.length ? html`<p class="deal-total">Up to <b>${Math.max(...onSale.map((p) => p.pricing.savePercent))}% off</b> · ${onSale.length} ${noun()} on sale</p>` : ''}</div>
        ${onSale.length ? html`<div class="deal-tools">
            <div class="seg" role="tablist" aria-label="Show deals">
              <button type="button" role="tab" data-dv="all" aria-selected="true">All</button>
              <button type="button" role="tab" data-dv="ending" aria-selected="false">⏱ Ending soon</button>
              <button type="button" role="tab" data-dv="instock" aria-selected="false">In stock</button>
            </div>
            <label class="deal-min">At least <b id="dMinTxt">0%</b> off <input type="range" id="dMin" min="0" max="${Math.max(...onSale.map((p) => p.pricing.savePercent))}" step="5" value="0" aria-label="Lowest discount"></label>
            <label><span class="sr-only">Sort deals</span><select class="select" id="dSort"><option value="discount">Biggest discount</option><option value="saving">Biggest saving in Rs</option><option value="price">Lowest price</option><option value="ending">Ending soonest</option></select></label>
          </div>
          <p class="muted" id="dCount" aria-live="polite"></p>
          <div class="grid" id="dealGrid"></div>`
          : html`<div class="empty"><div class="no-photo">🏷</div><h3>No discounts right now</h3><p class="muted">New deals drop every week. Check back soon!</p><a class="btn btn-primary" href="/shop" data-link>Browse all ${noun()}</a></div>`}
      </div></section>`);
    if (!onSale.length) return;
    const d = { view: 'all', min: 0, sort: 'discount' };
    const saving = (p) => p.pricing.list - p.pricing.price;
    const ends = (p) => p.pricing.endsInSec ?? Infinity;
    const drawDeals = () => {
      let list = onSale.filter((p) => p.pricing.savePercent >= d.min);
      if (d.view === 'ending') list = list.filter((p) => ends(p) < 48 * 3600);
      if (d.view === 'instock') list = list.filter((p) => p.stock.status !== 'out');
      const by = { discount: (a, b) => b.pricing.savePercent - a.pricing.savePercent, saving: (a, b) => saving(b) - saving(a),
        price: (a, b) => a.pricing.price - b.pricing.price, ending: (a, b) => ends(a) - ends(b) }[d.sort];
      list.sort(by);
      $('#dCount').textContent = `${list.length} deal${list.length === 1 ? '' : 's'} · you save up to ${money(Math.max(0, ...list.map(saving)))} on one item`;
      morph(() => {
        mount($('#dealGrid'), list.length ? html`${list.map(productCard)}` : html`<div class="empty"><h3>No deals match</h3><p class="muted">Lower the discount or show all deals.</p></div>`);
        // Deals ending within an hour pulse, so they are hard to miss.
        $$('#dealGrid .card', app).forEach((c) => {
          const p = productIndex.get(Number(c.dataset.id));
          if (p && ends(p) < 3600) c.classList.add('ending-now');
        });
        wire($('#dealGrid'));
      });
    };
    $$('[data-dv]', app).forEach((b) => b.addEventListener('click', () => {
      d.view = b.dataset.dv; $$('[data-dv]', app).forEach((x) => x.setAttribute('aria-selected', String(x === b))); drawDeals();
    }));
    $('#dMin').addEventListener('input', (e) => { d.min = Number(e.target.value); $('#dMinTxt').textContent = `${d.min}%`; drawDeals(); });
    $('#dSort').addEventListener('change', (e) => { d.sort = e.target.value; drawDeals(); });
    drawDeals();
  });

  /* ---------------- TOOL FINDER: job → questions → matched products ---------------- */
  const JOBS = [
    { key: 'screws', icon: '🪛', title: 'Fixing screws', sub: 'Furniture, fittings, panels', sim: 'screw', q: [
      { text: 'Which screw heads?', opts: [['⊖ Slotted', { 'screws-slotted': 4 }], ['⊕ Phillips / cross', { 'screws-phillips': 4 }], ['Both / not sure', { 'screws-slotted': 2, 'screws-phillips': 2 }]] },
      { text: 'Working near electrical wiring?', opts: [['⚡ Yes, electrical work', { electrical: 5 }], ['No', {}]] },
      { text: 'How do you drive them?', opts: [['🔋 Cordless drill / driver', { 'power-driver': 6, magnetic: 2 }], ['✋ By hand', { 'power-driver': -4 }]] }] },
    { key: 'electrical', icon: '⚡', title: 'Electrical wiring', sub: 'Panels, sockets, cables', sim: 'cutter', q: [
      { text: 'How thick is the wire or cable?', slider: { min: 0.5, max: 35, step: 0.5, unit: 'mm²', start: 2.5, map: (v) => (v <= 6 ? { 'wire-cut': 4, grip: 2 } : { 'cable-cut': 6, 'wire-cut': 1 }) } },
      { text: 'What else do you need to do?', opts: [['Strip, twist & bend wires', { grip: 3 }], ['Work inside tight boxes', { 'tight-space': 4 }], ['Fix switches & sockets', { electrical: 3, 'screws-slotted': 2, 'screws-phillips': 2 }]] }] },
    { key: 'plumbing', icon: '🚰', title: 'Plumbing', sub: 'Pipes, fittings, taps', q: [
      { text: 'What pipe are you working with?', opts: [['PPR / PVC / plastic', { 'pipe-plastic': 6, plumbing: 2 }], ['Steel / GI pipe', { 'metal-cut': 4, clamp: 2, plumbing: 2 }], ['Just tightening fittings', { nuts: 4, clamp: 2, plumbing: 2 }]] },
      { text: 'Any stuck or rounded nuts?', opts: [['Yes, rounded / stuck', { clamp: 5 }], ['No', {}]] }] },
    { key: 'nuts', icon: '🔩', title: 'Nuts & bolts', sub: 'Machines, cars, bikes', sim: 'torque', q: [
      { text: 'What kind of fastener?', opts: [['Hex nuts & bolts', { nuts: 4, 'socket-drive': 2 }], ['Allen / hex-socket screws', { 'hex-socket': 6 }], ['Nuts on long studs / recessed', { 'recessed-nuts': 6 }], ['Many sizes, car/bike work', { 'socket-drive': 6, automotive: 3 }]] },
      { text: 'Is it rounded or rusted?', opts: [['Yes', { clamp: 5 }], ['No', {}]] }] },
    { key: 'measure', icon: '📏', title: 'Measuring', sub: 'Rooms, plots, cutting lengths', sim: 'tape', q: [
      { text: 'Longest distance you measure?', slider: { min: 1, max: 30, step: 0.5, unit: 'm', start: 4, map: (v) => (v <= 3.5 ? { 'measure-short': 6, 'measure-mid': 3 } : v <= 5 ? { 'measure-mid': 6 } : v <= 15 ? { 'measure-long': 6, 'measure-xl': 2 } : { 'measure-xl': 6 }) } }] },
    { key: 'level', icon: '🫧', title: 'Levelling', sub: 'Shelves, tiles, walls', sim: 'level', q: [
      { text: 'What are you levelling?', opts: [['Shelves, frames, fixtures', { 'level-short': 2, 'level-long': 3 }], ['Tiles & floors', { tiling: 5, 'level-long': 3 }], ['Brick, block & plaster', { masonry: 6 }], ['Pipes, conduit, tight spots', { 'level-short': 6 }]] }] },
    { key: 'drilling', icon: '🌀', title: 'Drilling holes', sub: 'Steel, wood, concrete', q: [
      { text: 'What material?', opts: [['Wood / plastic', { 'drill-wood': 5, 'drill-deep': 1, 'drill-steel': 1 }], ['Mild steel / aluminium', { 'drill-steel': 6, 'drill-stainless': 2 }], ['Stainless / hard steel', { 'drill-stainless': 7, 'drill-steel': 2 }], ['Concrete / brick', { 'drill-concrete': 7, masonry: 1 }]] },
      { text: 'How deep?', opts: [['Normal holes', {}], ['Deep / through walls', { 'drill-deep': 5 }]] }] },
    { key: 'wood', icon: '🪚', title: 'Carpentry', sub: 'Shuttering, furniture, doors', sim: 'hammer', q: [
      { text: 'What will you do most?', opts: [['Drive nails', { nailing: 6, woodwork: 2, 'nail-pull': 1 }], ['Pull nails out', { 'nail-pull': 6, nailing: 1 }], ['Plane & trim wood', { 'wood-plane': 6, woodwork: 2 }], ['Cut board & carton', { 'board-cut': 6, woodwork: 1 }]] }] },
    { key: 'metal', icon: '🛠', title: 'Sheet metal & aluminium', sub: 'Windows, ducting, signboards', q: [
      { text: 'What do you need?', opts: [['Join sheets with rivets', { rivet: 7, 'drill-steel': 2 }], ['Cut rod, pipe & bolts', { 'metal-cut': 6, clamp: 1 }], ['Drill holes in metal', { 'drill-steel': 5, 'drill-stainless': 2, rivet: 1 }]] }] },
    { key: 'tiles', icon: '🧱', title: 'Tiles & stone', sub: 'Cutting, laying, levelling', q: [
      { text: 'Which part of the job?', opts: [['Cutting tile, marble, granite', { 'tile-cut': 7, tiling: 1 }], ['Laying & levelling', { tiling: 5, masonry: 3, 'level-long': 2 }], ['Drilling for fixings', { 'drill-concrete': 6, 'measure-mid': 1 }]] }] }
  ];

  function scoreProducts(products, weights) {
    return products.map((p) => {
      let score = 0; const why = [];
      for (const t of p.tags || []) { const w = weights[t] || 0; if (w) { score += w; if (w > 0) why.push(t); } }
      if (p.stock.status === 'out') score -= 3;
      if (p.pricing.onSale) score += 0.5;
      return { p, score, why };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.p.pricing.price - b.p.pricing.price);
  }

  /** Side-by-side table of matches: price, stock, rating, why it fits, and specs. */
  function openCompare(rows, TAGS) {
    const specNames = [...new Set(rows.flatMap((r) => (r.p.specs || []).map((x) => x.label)))].slice(0, 8);
    const dlg = document.createElement('dialog');
    dlg.className = 'compare';
    dlg.setAttribute('aria-label', 'Compare products');
    const cheapest = Math.min(...rows.map((r) => r.p.pricing.price));
    mount(dlg, html`<div class="cmp-head"><h3>Compare</h3><button type="button" class="lb-btn dark" data-close aria-label="Close">✕</button></div>
      <div class="cmp-wrap"><table class="cmp">
        <tr><th></th>${rows.map((r, i) => html`<th>${i === 0 ? html`<span class="badge badge-hot">🏆 Best match</span>` : ''}<div class="cmp-img">${photo(r.p.images[0], '')}</div><a href="/product/${r.p.slug}" data-link>${r.p.name}</a></th>`)}</tr>
        <tr><td>Price</td>${rows.map((r) => html`<td class="mono ${r.p.pricing.price === cheapest ? 'cmp-win' : ''}">${money(r.p.pricing.price)}${r.p.pricing.onSale ? html` <small>−${r.p.pricing.savePercent}%</small>` : ''}</td>`)}</tr>
        <tr><td>Stock</td>${rows.map((r) => html`<td>${r.p.stock.status === 'out' ? '✕ Sold out' : r.p.stock.status === 'low' ? `Only ${r.p.stock.left} left` : '✓ In stock'}</td>`)}</tr>
        <tr><td>Rating</td>${rows.map((r) => html`<td>${r.p.rating.count ? html`${stars(r.p.rating.avg)} (${r.p.rating.count})` : html`<span class="muted">No reviews yet</span>`}</td>`)}</tr>
        <tr><td>Good for</td>${rows.map((r) => html`<td>${r.why.slice(0, 3).map((t) => html`<div>✓ ${TAGS[t] || t}</div>`)}</td>`)}</tr>
        ${specNames.map((name) => html`<tr><td>${name}</td>${rows.map((r) => html`<td>${(r.p.specs || []).find((x) => x.label === name)?.value || html`<span class="muted">—</span>`}</td>`)}</tr>`)}
        <tr><td></td>${rows.map((r) => html`<td>${r.p.stock.status === 'out' ? '' : html`<button class="btn btn-primary btn-sm" type="button" data-add="${r.p.id}">Add to cart</button>`}</td>`)}</tr>
      </table></div>`);
    document.body.append(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]') || e.target.closest('a[href]')) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    state.cleanup.push(() => { if (dlg.open) dlg.close(); });
    dlg.showModal();
  }

  route(/^\/finder$/, async (app, _m, query) => {
    if (!featureOn('finder')) { go('/shop', { replace: true }); return; }
    setTitle('Tool Finder'); scrollTop();
    const { products } = await api('/products?sort=popular');
    remember(products);
    const TAGS = state.store.tags || {};
    let job = JOBS.find((j) => j.key === query.get('job')) || null;
    let step = 0; let answers = []; let destroySim = null; let finderKeys = null;
    const onKeys = (e) => finderKeys?.(e);
    document.addEventListener('keydown', onKeys);
    state.cleanup.push(() => document.removeEventListener('keydown', onKeys));
    const draw = () => {
      destroySim?.(); destroySim = null; finderKeys = null;
      if (!job) {
        mount(app, html`<section class="finder-hero"><div class="wrap">
          <div class="eyebrow">Tool Finder</div><h1>What are you working on?</h1>
          <p>Answer two or three quick questions and we'll match you with the right tools, and show you each one working.</p>
          <div class="job-grid">${JOBS.map((j, i) => html`<button class="job-card" type="button" data-job="${j.key}" data-delay="${i * 50}"><span class="job-icon">${j.icon}</span><b>${j.title}</b><span>${j.sub}</span></button>`)}</div>
        </div></section>`);
        $$('.job-card', app).forEach((b) => { b.style.animationDelay = `${b.dataset.delay}ms`; });
        return;
      }
      if (step < job.q.length) {
        const q = job.q[step];
        mount(app, html`<section class="finder-hero"><div class="wrap finder-layout">
          <div class="finder-q">
            <button class="link-btn" type="button" id="fBack">← ${step ? 'Back' : 'All jobs'}</button>
            <div class="finder-steps" role="progressbar" aria-valuemin="0" aria-valuemax="${job.q.length}" aria-valuenow="${step}" aria-label="Questions answered">${job.q.map((_, i) => html`<span class="${i < step ? 'done' : i === step ? 'now' : ''}"></span>`)}<span></span></div>
            <div class="eyebrow">${job.icon} ${job.title} · question ${step + 1} of ${job.q.length}</div>
            <h2>${q.text}</h2>
            ${q.slider ? html`<div class="finder-slider"><output id="fOut">${q.slider.start} ${q.slider.unit}</output>
                <input type="range" id="fRange" min="${q.slider.min}" max="${q.slider.max}" step="${q.slider.step}" value="${q.slider.start}" aria-label="${q.text}">
                <div class="fs-scale"><span>${q.slider.min} ${q.slider.unit}</span><span>${q.slider.max} ${q.slider.unit}</span></div>
                <button class="btn btn-primary btn-lg" type="button" id="fNext">Next →</button></div>`
              : html`<div class="finder-opts">${q.opts.map(([label], i) => html`<button class="finder-opt" type="button" data-opt="${i}"><kbd>${i + 1}</kbd>${label}</button>`)}</div>
                <p class="muted small finder-keys">Tip: press 1–${q.opts.length} on the keyboard.</p>`}
          </div>
          ${job.sim ? html`<div class="finder-sim"><div class="eyebrow">Try it while you decide</div><div id="fSim"></div></div>` : ''}
        </div></section>`);
        if (job.sim && (typeof NPI_SIMS !== 'undefined')) destroySim = NPI_SIMS.mount($('#fSim'), job.sim);
        $('#fBack').addEventListener('click', () => { if (step) { step--; answers.pop(); } else { job = null; history.replaceState({}, '', '/finder'); } morph(draw); });
        // The chosen answer lights up for a moment, then the next question slides in.
        const choose = (i) => {
          const b = $(`[data-opt="${i}"]`, app); if (!b || b.disabled) return;
          $$('[data-opt]', app).forEach((x) => { x.disabled = true; });
          b.classList.add('chosen');
          setTimeout(() => { answers.push(q.opts[i][1]); step++; morph(draw); }, NPI.prefersReducedMotion() ? 0 : 220);
        };
        $$('[data-opt]', app).forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.opt))));
        $('[data-opt]', app)?.focus({ preventScroll: true });
        finderKeys = (e) => {
          if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
          const n = Number(e.key);
          if (n >= 1 && n <= q.opts.length) choose(n - 1);
          if (e.key === 'Backspace' || e.key === 'ArrowLeft') $('#fBack')?.click();
        };
        if (q.slider) {
          const r = $('#fRange');
          r.addEventListener('input', () => { $('#fOut').textContent = `${r.value} ${q.slider.unit}`; });
          $('#fNext').addEventListener('click', () => { answers.push(q.slider.map(Number(r.value))); step++; morph(draw); });
        }
        return;
      }
      // results
      const weights = {};
      for (const a of answers) for (const [k, v] of Object.entries(a)) weights[k] = (weights[k] || 0) + v;
      const ranked = scoreProducts(products, weights);
      const best = ranked[0]; const alts = ranked.slice(1, 5);
      const kit = []; const seen = new Set();
      for (const r of ranked) { const c = r.p.category?.id; if (!seen.has(c)) { seen.add(c); kit.push(r.p); } if (kit.length === 3) break; }
      const kitTotal = kit.reduce((s, p) => s + p.pricing.price, 0);
      mount(app, html`<section class="finder-hero"><div class="wrap">
        <button class="link-btn" type="button" id="fRestart">↺ Start again</button>
        <div class="eyebrow">${job.icon} ${job.title}: your match</div>
        ${best ? html`<div class="finder-best">
            <button class="fb-media card-media" type="button" data-demo-host="${best.p.id}" aria-label="Watch ${best.p.name}">${reel(best.p, { eager: true })}<span class="play-hint">▶ Watch it work</span></button>
            <div class="fb-info"><span class="badge badge-hot">🏆 Best match</span><h2>${best.p.name}</h2>
              <ul class="fb-why">${best.why.slice(0, 4).map((t) => html`<li>✓ ${TAGS[t] || t}</li>`)}</ul>
              ${priceHTML(best.p.pricing, true)}${stockHTML(best.p.stock)}
              <div class="buy-row"><button class="btn btn-primary btn-lg" type="button" data-add="${best.p.id}">Add to cart</button><a class="btn btn-ghost btn-lg" href="/product/${best.p.slug}" data-link>Details</a></div></div></div>`
          : html`<div class="empty"><h3>No exact match yet</h3><p class="muted">Tell us about your job and we'll advise you.</p><a class="btn btn-primary" href="/contact" data-link>Ask an expert</a></div>`}
        ${kit.length > 1 ? html`<div class="finder-kit"><div><div class="eyebrow">Complete the job</div><h3>Your ${job.title.toLowerCase()} kit</h3>
            <div class="kit-items">${kit.map((p) => html`<span class="kit-item">${photo(p.images[0], p.name)}<small>${p.name}</small></span>`)}</div></div>
            <div class="kit-buy"><span class="price">${money(kitTotal)}</span><button class="btn btn-primary btn-lg" type="button" id="kitAdd">Add all ${kit.length} to cart</button></div></div>` : ''}
        ${alts.length ? html`<div class="section-head"><div><div class="eyebrow">Also a good fit</div><h2>Alternatives.</h2></div>
            <button class="btn btn-dark" type="button" id="fCompare">⇄ Compare side by side</button></div><div class="grid">${alts.map((r) => productCard(r.p))}</div>` : ''}
      </div></section>`);
      $('#fCompare')?.addEventListener('click', () => openCompare([best, ...alts].filter(Boolean).slice(0, 4), TAGS));
      $('#fRestart').addEventListener('click', () => { job = null; step = 0; answers = []; history.replaceState({}, '', '/finder'); draw(); });
      $('#kitAdd')?.addEventListener('click', (e) => { kit.forEach((p) => addToCart(p, 1, e.currentTarget)); });
      wire(app);
    };
    const onJob = (e) => {
      const b = e.target.closest('[data-job]'); if (!b) return;
      job = JOBS.find((j) => j.key === b.dataset.job); step = 0; answers = [];
      history.replaceState({}, '', `/finder?job=${job.key}`); draw(); scrollTop();
    };
    app.addEventListener('click', onJob);
    state.cleanup.push(() => app.removeEventListener('click', onJob));
    draw();
    state.cleanup.push(() => destroySim?.());
  });

  /* ---------------- TOOL LAB ---------------- */
  route(/^\/lab$/, async (app, _m, query) => {
    if (!featureOn('lab')) { go('/shop', { replace: true }); return; }
    setTitle('Tool Lab'); scrollTop();
    const keys = NPI_SIMS.KEYS;
    let current = keys.includes(query.get('tool')) ? query.get('tool') : 'torque';
    mount(app, html`<section class="section section-dark"><div class="wrap">
      <div class="section-head"><div><div class="eyebrow">Interactive</div><h1>The Tool Lab.</h1></div>
        <p>Hands-on simulations of how our tools work. Use your mouse, finger or keyboard. Pick a tool:</p></div>
      <div class="lab-tabs" id="labTabs">${keys.map((k) => html`<button class="lab-tab" type="button" data-sim="${k}">${ICON(NPI_SIMS.META[k].icon)} ${NPI_SIMS.META[k].title}</button>`)}</div>
      <div class="lab-layout"><div id="labSim"></div>
        <div class="lab-side"><h3 id="labTitle"></h3><p id="labHow"></p><p class="lesson" id="labLesson"></p>
          <h4 class="eyebrow">Shop this tool</h4><div class="lab-products" id="labProducts"></div></div></div>
    </div></section>`);
    const { products } = await api('/products?sort=popular');
    remember(products);
    let destroy = null;
    const show = (k) => {
      current = k; destroy?.(); destroy = NPI_SIMS.mount($('#labSim'), k);
      const m = NPI_SIMS.META[k];
      $('#labTitle').textContent = m.title; $('#labHow').textContent = m.how; $('#labLesson').textContent = `💡 ${m.lesson}`;
      $$('#labTabs .lab-tab').forEach((t) => t.classList.toggle('active', t.dataset.sim === k));
      const matches = products.filter((p) => p.sim === k).slice(0, 4);
      mount($('#labProducts'), matches.length ? html`${matches.map((p) => html`<a class="lab-product" href="/product/${p.slug}" data-link>${photo(p.images[0], p.name)}<div><div class="lp-name">${p.name}</div><span class="price">${money(p.pricing.price)}</span></div></a>`)}`
        : html`<p class="muted">Matching tools are coming soon.</p>`);
      history.replaceState({}, '', `/lab?tool=${k}`);
    };
    $('#labTabs').addEventListener('click', (e) => { const t = e.target.closest('[data-sim]'); if (t) show(t.dataset.sim); });
    show(current);
    state.cleanup.push(() => destroy?.());
  });

  /* Full-screen photo viewer: zoom (wheel, pinch, double tap, + −), drag to
     look around, swipe or arrow keys for the next photo. */
  function openLightbox(images, start = 0, alt = '') {
    if (!images.length) return;
    const dlg = document.createElement('dialog');
    dlg.className = 'lightbox';
    dlg.setAttribute('aria-label', `${alt} photos`);
    mount(dlg, html`<div class="lb-top"><span class="lb-count" aria-live="polite"></span><span class="lb-help muted">Pinch, scroll or double-tap to zoom · drag to look around</span>
        <button type="button" class="lb-btn" data-lb="out" aria-label="Zoom out">−</button><button type="button" class="lb-btn" data-lb="in" aria-label="Zoom in">+</button><button type="button" class="lb-btn" data-lb="close" aria-label="Close">✕</button></div>
      <div class="lb-stage"><img class="lb-img" alt="${alt}" draggable="false"></div>
      ${images.length > 1 ? html`<button type="button" class="lb-nav prev" data-lb="prev" aria-label="Previous photo">‹</button><button type="button" class="lb-nav next" data-lb="next" aria-label="Next photo">›</button>
        <div class="lb-thumbs">${images.map((u, i) => html`<button type="button" data-lb-i="${i}" aria-label="Photo ${i + 1}"><img src="${u}" alt=""></button>`)}</div>` : ''}`);
    document.body.append(dlg);
    const img = $('.lb-img', dlg); const stage = $('.lb-stage', dlg);
    let i = start; let z = 1; let x = 0; let y = 0;
    const apply = () => {
      const max = (z - 1) * 0.5;
      x = Math.max(-max * stage.clientWidth, Math.min(max * stage.clientWidth, x));
      y = Math.max(-max * stage.clientHeight, Math.min(max * stage.clientHeight, y));
      img.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
      stage.classList.toggle('zoomed', z > 1);
    };
    const zoom = (to) => { z = Math.max(1, Math.min(4, to)); if (z === 1) { x = 0; y = 0; } apply(); };
    const show = (n) => {
      i = (n + images.length) % images.length; z = 1; x = 0; y = 0;
      img.src = images[i]; apply();
      $('.lb-count', dlg).textContent = `${i + 1} / ${images.length}`;
      $$('[data-lb-i]', dlg).forEach((b) => b.classList.toggle('on', Number(b.dataset.lbI) === i));
    };
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-lb],[data-lb-i]');
      if (!b) { if (e.target === dlg) dlg.close(); return; }
      if (b.dataset.lbI) show(Number(b.dataset.lbI));
      else ({ close: () => dlg.close(), in: () => zoom(z + 0.75), out: () => zoom(z - 0.75), prev: () => show(i - 1), next: () => show(i + 1) })[b.dataset.lb]();
    });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') show(i + 1); else if (e.key === 'ArrowLeft') show(i - 1);
      else if (e.key === '+' || e.key === '=') zoom(z + 0.75); else if (e.key === '-') zoom(z - 0.75);
    });
    stage.addEventListener('wheel', (e) => { e.preventDefault(); zoom(z * (e.deltaY < 0 ? 1.15 : 0.87)); }, { passive: false });
    stage.addEventListener('dblclick', () => zoom(z > 1 ? 1 : 2.5));
    // Pointers: one finger drags (or swipes when not zoomed), two fingers pinch.
    const pts = new Map(); let pinch0 = 0; let z0 = 1; let last = null; let swipeX = null; let lastTap = 0;
    stage.addEventListener('pointerdown', (e) => {
      stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, e);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); z0 = z; }
      last = e; swipeX = e.clientX;
      if (e.pointerType === 'touch') { if (Date.now() - lastTap < 300) zoom(z > 1 ? 1 : 2.5); lastTap = Date.now(); }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, e);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; zoom(z0 * (Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / (pinch0 || 1))); return; }
      if (z > 1 && last) { x += e.clientX - last.clientX; y += e.clientY - last.clientY; apply(); }
      last = e;
    });
    const up = (e) => {
      pts.delete(e.pointerId);
      if (z === 1 && swipeX !== null && pts.size === 0 && Math.abs(e.clientX - swipeX) > 50 && images.length > 1) show(i + (e.clientX < swipeX ? 1 : -1));
      swipeX = null; last = null;
    };
    stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
    dlg.addEventListener('close', () => dlg.remove());
    state.cleanup.push(() => { if (dlg.open) dlg.close(); });
    show(start); dlg.showModal();
  }

  /* ---------------- PRODUCT ---------------- */
  const waNumber = () => (state.store?.settings.contact_whatsapp || '').replace(/[^0-9]/g, '').replace(/^0/, '92');
  const waLinkFor = (text) => `https://wa.me/${waNumber()}?text=${encodeURIComponent(text)}`;
  /** "Often bought together": this product plus up to two in-stock ones from the same shelf. */
  function bundleHTML(p, related) {
    if (p.stock.status === 'out') return '';
    const extra = related.filter((r) => r.stock.status !== 'out' && r.category?.id === p.category?.id).slice(0, 2);
    if (!extra.length) return '';
    const items = [p, ...extra];
    return html`<div class="bundle" id="bundle"><h4>Often bought together</h4>
      <div class="bundle-items">${items.map((it, i) => html`<label class="bundle-item">
        <input type="checkbox" data-bundle="${it.id}" checked ${i === 0 ? 'disabled' : ''}>
        <span class="bundle-img">${photo(it.images?.[0], '')}</span>
        <span class="bundle-name">${i === 0 ? html`<b>This item:</b> ` : ''}${it.name}</span>
        <span class="mono">${money(it.pricing.price)}</span></label>`)}</div>
      <div class="bundle-foot"><span>Together: <b class="mono" id="bundleTotal"></b></span><button class="btn btn-primary btn-sm" type="button" id="bundleAdd"></button></div></div>`;
  }
  route(/^\/product\/([a-z0-9-]+)$/, async (app, [slug]) => {
    const { product: p, reviews, related, canReview } = await productData(slug);
    prefetched.delete(slug);
    remember([p, ...related]);
    setTitle(p.name); scrollTop();
    state.recent = [p.id, ...state.recent.filter((x) => x !== p.id)].slice(0, 12);
    NPI.store.set('npi_recent', state.recent);
    const pr = p.pricing;
    const media = [...p.images.map((u) => ({ type: 'img', u })), ...(p.video ? [{ type: 'video', u: p.video }] : [])];
    const stockPct = p.stock.status === 'low' ? Math.max(8, (p.stock.left / 10) * 100) : p.stock.status === 'out' ? 0 : 85;
    const isOwner = state.user?.role === 'owner';
    const max = p.stock.status === 'low' ? p.stock.left : 999;

    mount(app, html`
      <section class="section-tight"><div class="wrap">
        <div class="crumbs"><a href="/" data-link>Home</a> / <a href="/shop" data-link>Shop</a> / ${p.category ? html`<a href="/shop?category=${p.category.slug}" data-link>${p.category.name}</a> / ` : ''}${p.name}</div><br>
        <div class="pdp">
          <div class="pdp-gallery">
            ${p.images.length ? html`<div class="pdp-label">▶ Product video: see it working</div><div class="pdp-video" id="pdpVideo"></div><div class="pdp-label">📷 Photos (${media.length}): ${matchMedia('(hover: none)').matches ? 'swipe to see more' : 'hover to magnify'}</div>` : ''}
            <div id="pdpPhotos">
            <div class="pdp-stage stage-dark" id="pdpStage">
              <div id="pdpView">${p.images.length ? reel(p, { eager: true, tag: '▶ In action' }) : html`<div class="reel"><span class="no-photo">📷</span></div>`}</div>
              <div class="zoom-lens" id="zoomLens"></div>
              ${p.images.length ? html`<button class="watch-btn" type="button" id="watchBtn">▶ Watch it in action</button>` : ''}
              <div class="card-badges">${pr.onSale ? html`<span class="badge ${badgeClass(pr.theme)}">${pr.label || 'Sale'} −${pr.savePercent}%</span>` : ''}</div></div>
            ${media.length > 1 ? html`<div class="thumbs" id="thumbs">${media.map((m, i) => html`<button class="thumb ${i === 0 ? 'active' : ''}" type="button" data-i="${i}" aria-label="View image ${i + 1}">${m.type === 'img' ? html`<img src="${m.u}" alt="" draggable="false">` : html`<span>🎬</span>`}</button>`)}</div>` : ''}
            </div>
          </div>
          <div class="pdp-info">
            <div class="eyebrow">${p.category?.name || ''}${p.sku ? html` · <span class="mono">SKU ${p.sku}</span>` : ''}</div>
            <h1>${p.name}</h1>
            <div class="pdp-meta">
              ${p.rating.count ? html`<a href="#reviews" class="rating" data-tabjump="reviews">${stars(p.rating.avg)} ${p.rating.avg} (${p.rating.count} review${p.rating.count === 1 ? '' : 's'})</a>` : ''}
              ${p.soldThisWeek >= 3 ? html`<span>🔥 ${p.soldThisWeek} sold this week</span>` : ''}
              ${p.sim !== 'none' ? html`<a href="#try" class="link-btn">▶ Try it in 3 seconds</a>` : ''}
            </div>
            <div class="pdp-price-box ${pr.onSale ? 'on-sale' : ''} ${pr.theme === 'jumma' ? 'theme-jumma' : ''}">
              <div id="pdpPrice">${priceHTML(pr, true)}</div>
              ${pr.endsInSec ? html`<div class="deal-ends">⏱ ${pr.label} price ends in <span data-countdown="${pr.endsInSec}" data-done="now"></span></div>` : ''}
              ${!pr.onSale && pr.upcoming ? html`<div class="upcoming">🌙 ${pr.upcoming.name} price <b>${money(pr.upcoming.price)}</b> starts in <span data-countdown="${pr.upcoming.startsInSec}" data-done="now!"></span></div>` : ''}
            </div>
            <div class="stock-meter ${p.stock.status}" id="pdpStock" aria-live="polite">${stockHTML(p.stock)}<div class="bar"><span data-w="${stockPct}"></span></div></div>
            ${p.bulk ? html`<div class="bulk-hint">📦 <b>Bulk deal:</b> buy <b>${p.bulk.minQty} or more</b> and save an extra <b>${p.bulk.percent}%</b>, applied automatically.</div>` : ''}
            ${p.stock.status !== 'out' ? html`<div class="buy-row" id="buyRow">
              <div class="qty"><button type="button" id="qDec" aria-label="Decrease">−</button><input id="qInput" type="number" min="1" max="${max}" value="1" aria-label="Quantity"><button type="button" id="qInc" aria-label="Increase">+</button></div>
              <button class="btn btn-primary btn-lg" type="button" id="addBtn">Add to cart</button>
              <button class="btn btn-dark btn-lg" type="button" id="buyNow">Buy now</button>
            </div>
            <div class="buy-live" id="buyLive" aria-live="polite"></div>` : html`<div class="bulk-hint">This tool is out of stock right now. <a href="/contact" data-link>Ask us</a> when it's back, or save it ♡.</div>`}
            <div class="buy-row">
              <button class="btn btn-ghost-dark btn-sm" type="button" data-wish="${p.id}">${state.wish.includes(p.id) ? '♥' : '♡'}</button>
              <button class="btn btn-ghost-dark btn-sm" type="button" id="shareBtn">↗ Share</button>
              ${waNumber() ? html`<a class="btn btn-ghost-dark btn-sm" target="_blank" rel="noopener noreferrer" href="${waLinkFor(`Assalam o Alaikum, I have a question about ${p.name} (${location.origin}/product/${p.slug})`)}">💬 Ask on WhatsApp</a>` : ''}
              ${isOwner ? html`<a class="btn btn-green btn-sm" href="/admin#/products/${p.id}">✎ Edit this product</a>` : ''}
            </div>
            ${bundleHTML(p, related)}
            <a class="link-btn" href="/finder" data-link data-feature="finder">🧭 Not sure it's the right tool? Ask the Tool Finder</a>
            <div class="assure"><div><b>🛡</b>Genuine &amp; warranty</div><div><b>💵</b>Cash on delivery</div><div><b>↩</b>Easy returns</div></div>
            <div>
              <div class="tabs" role="tablist">
                <button class="tab-btn active" role="tab" data-tab="overview">Overview</button>
                <button class="tab-btn" role="tab" data-tab="specs">Specs</button>
                <button class="tab-btn" role="tab" data-tab="uses">Uses</button>
                <button class="tab-btn" role="tab" data-tab="reviews" id="reviews">Reviews (${reviews.length})</button>
              </div>
              <div class="tab-panel" data-panel="overview"><p>${p.description || 'Description coming soon.'}</p></div>
              <div class="tab-panel" data-panel="specs" hidden>${p.specs.length ? html`<table class="specs-table">${p.specs.map((s) => html`<tr><td>${s.label}</td><td>${s.value}</td></tr>`)}</table>` : html`<p class="muted">Specs coming soon.</p>`}</div>
              <div class="tab-panel" data-panel="uses" hidden>${p.uses.length ? html`<ul class="uses-list">${p.uses.map((u) => html`<li>${u}</li>`)}</ul>` : html`<p class="muted">Coming soon.</p>`}</div>
              <div class="tab-panel" data-panel="reviews" hidden>
                ${p.rating.count ? html`<div class="rating-summary"><span class="big">${p.rating.avg}</span><div>${stars(p.rating.avg)}<div class="muted">${p.rating.count} verified review${p.rating.count === 1 ? '' : 's'}</div></div></div>` : html`<p class="muted">No reviews yet. Customers who received this tool can review it here.</p>`}
                ${canReview ? html`<form class="form-card" id="reviewForm"><h4>Write a review</h4><br>
                  <div class="rating-input">${[5, 4, 3, 2, 1].map((n) => html`<input type="radio" name="rating" value="${n}" id="r${n}" ${n === 5 ? 'checked' : ''}><label for="r${n}" title="${n} stars">★</label>`)}</div>
                  <div class="field"><label for="rvBody">Your experience</label><textarea id="rvBody" name="body" maxlength="1000" placeholder="How did the tool perform?"></textarea></div>
                  <button class="btn btn-primary" type="submit">Post review</button></form>` : ''}
                ${reviews.map((r) => html`<div class="review"><div class="review-head"><b>${r.name} <span class="muted">✓ Verified buyer</span></b><span class="muted">${NPI.date(r.createdAt)}</span></div>${stars(r.rating)}${r.body ? html`<p>${r.body}</p>` : ''}</div>`)}
              </div>
            </div>
          </div>
        </div>
        ${p.sim !== 'none' ? html`<div class="try-panel section-dark lab-layout reveal" id="try"><div id="pdpSim"></div>
          <div class="lab-side"><div class="eyebrow">Tool Lab</div><h3>Try the ${NPI_SIMS.META[p.sim]?.title || 'tool'}</h3><p>${NPI_SIMS.META[p.sim]?.how || ''}</p><p class="lesson">💡 ${NPI_SIMS.META[p.sim]?.lesson || ''}</p>
          ${p.stock.status !== 'out' ? html`<button class="btn btn-primary btn-block" type="button" data-add="${p.id}">Like it? Add to cart</button>` : ''}</div></div>` : ''}
      </div></section>
      ${related.length ? html`<section class="section section-white"><div class="wrap">
        <div class="section-head"><div><div class="eyebrow">You may also need</div><h2>Complete the kit.</h2></div></div>
        <div class="grid">${related.map(productCard)}</div></div></section>` : ''}`);

    // product video (default) ↔ photos
    let pdpPlayer = null;
    if ($('#pdpVideo') && (typeof NPI_DEMO !== 'undefined')) {
      NPI_DEMO.create($('#pdpVideo'), p, { mode: 'inline', onBuy: (btn) => addToCart(p, 1, btn) }).then((pl) => { pdpPlayer = pl; });
      state.cleanup.push(() => pdpPlayer?.destroy());
    }
    // The photo that flew in from the card keeps its name until the move ends.
    const hero = $('#pdpView .reel-img.is-on');
    if (hero && document.startViewTransition) { hero.style.viewTransitionName = 'product-hero'; hero.setAttribute('data-vt', ''); }
    setTimeout(() => { if (hero && !document.querySelector('.card [data-vt]')) { hero.style.viewTransitionName = ''; hero.removeAttribute('data-vt'); } }, 1200);

    // Live stock and price: checked every minute while the page is open, so
    // customers see what the shop really has (stock follows RetailOS).
    const live = setInterval(async () => {
      if (document.hidden) return;
      try {
        const { product: n } = await api(`/products/${encodeURIComponent(slug)}`);
        const stockChanged = n.stock.status !== p.stock.status || n.stock.left !== p.stock.left;
        const priceChanged = n.pricing.price !== p.pricing.price;
        if (stockChanged) {
          const pct = n.stock.status === 'low' ? Math.max(8, (n.stock.left / 10) * 100) : n.stock.status === 'out' ? 0 : 85;
          const box = $('#pdpStock');
          box.className = `stock-meter ${n.stock.status} just-updated`;
          mount(box, html`${stockHTML(n.stock)}<div class="bar"><span data-w="${pct}"></span></div>`);
          p.stock = n.stock;
        }
        if (priceChanged) {
          const box = $('#pdpPrice');
          mount(box, priceHTML(n.pricing, true));
          box.classList.add('just-updated');
          p.pricing = n.pricing;
        }
      } catch { /* offline: try again next minute */ }
    }, 60_000);
    state.cleanup.push(() => clearInterval(live));

    // gallery: clip player, thumbnails, magnifier lens for close-ups
    const stg = $('#pdpStage');
    const viewReel = () => $('#pdpView .reel');
    let showing = 0;
    const showMedia = (i) => {
      showing = i;
      const m = media[i];
      stopReel(viewReel());
      $$('#thumbs .thumb').forEach((t) => t.classList.toggle('active', Number(t.dataset.i) === i));
      if (m.type === 'video') { mount($('#pdpView'), html`<div class="reel playing-video"><video class="reel-video" src="${m.u}" autoplay muted loop playsinline controls></video></div>`); return; }
      mount($('#pdpView'), html`<div class="reel" data-motion="${p.motion}" data-imgs="${JSON.stringify([m.u, ...p.images.filter((u) => u !== m.u)].slice(0, 4))}"><img class="reel-img is-on" src="${m.u}" alt="${p.name}" draggable="false"><div class="reel-bar"><span></span></div><span class="reel-tag">▶ In action</span></div>`);
    };
    $('#thumbs')?.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) showMedia(Number(b.dataset.i)); });
    $('#watchBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = viewReel(); if (!r) return;
      if (r._playing) { stopReel(r); e.currentTarget.textContent = '▶ Watch it in action'; }
      else { playReel(r); e.currentTarget.textContent = '❚❚ Pause'; }
    });
    // autoplay the clip once when the page opens, so customers immediately see it working

    const lens = $('#zoomLens');
    stg.addEventListener('mousemove', (e) => {
      const r = viewReel(); const img = $('.reel-img.is-on', stg);
      if (!img || r?._playing || e.target.closest('.watch-btn')) { stg.classList.remove('lens-on'); return; }
      const box = img.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width; const y = (e.clientY - box.top) / box.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) { stg.classList.remove('lens-on'); return; }
      const sr = stg.getBoundingClientRect();
      const scale = 2.6;
      lens.style.backgroundImage = `url("${img.currentSrc || img.src}")`;
      lens.style.backgroundSize = `${box.width * scale}px ${box.height * scale}px`;
      lens.style.backgroundPosition = `${sr.width / 2 - x * box.width * scale}px ${sr.height / 2 - y * box.height * scale}px`;
      stg.classList.add('lens-on');
    });
    stg.addEventListener('mouseleave', () => stg.classList.remove('lens-on'));
    // Click or tap the photo for the full-screen viewer.
    stg.addEventListener('click', (e) => {
      if (e.target.closest('button, video') || viewReel()?._playing || !p.images.length) return;
      openLightbox(p.images, Math.min(showing, p.images.length - 1), p.name);
    });
    if (p.images.length) { stg.classList.add('can-open'); stg.title = 'Open full screen'; }
    // Swipe left / right through the photos on phones.
    let touchX = null;
    stg.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
    stg.addEventListener('touchend', (e) => {
      if (touchX === null || media.length < 2) return;
      const dx = e.changedTouches[0].clientX - touchX; touchX = null;
      if (Math.abs(dx) < 40) return;
      showMedia((showing + (dx < 0 ? 1 : -1) + media.length) % media.length);
    }, { passive: true });
    // tabs
    const showTab = (name) => {
      $$('.tab-btn', app).forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
      $$('.tab-panel', app).forEach((pn) => { pn.hidden = pn.dataset.panel !== name; });
    };
    $$('.tab-btn', app).forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    $$('[data-tabjump]', app).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); showTab(a.dataset.tabjump); $('#reviews').scrollIntoView({ behavior: 'smooth', block: 'center' }); }));
    $$('a[href="#try"]', app).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); $('#try').scrollIntoView({ behavior: 'smooth', block: 'center' }); }));
    // qty & buy, with the live price from the server (deals and bulk discount included)
    const qIn = $('#qInput');
    const qty = () => Math.max(1, Math.min(max, Number.parseInt(qIn?.value, 10) || 1));
    let liveSeq = 0; let liveTimer = null;
    const updateLive = () => {
      const box = $('#buyLive'); if (!box) return;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(async () => {
        const n = qty(); const mine = ++liveSeq;
        let line;
        try { line = (await api('/cart/quote', { method: 'POST', body: { items: [{ productId: p.id, qty: n }] } })).lines[0]; } catch { return; }
        if (mine !== liveSeq || !line || line.problem === 'unavailable') return;
        const S = state.store.settings;
        const freeOver = Number(S.free_delivery_over) || 0;
        const inCart = (state.lastQuote?.subtotal || 0);
        const after = inCart + line.lineTotal;
        const bulk = p.bulk;
        mount(box, html`
          <div class="live-total"><span>${line.qty} × ${money(line.unit)}</span><b class="mono">${money(line.lineTotal)}</b></div>
          ${line.unit < line.listUnit ? html`<div class="live-save">You save ${money((line.listUnit - line.unit) * line.qty)} ${line.label ? html`<span class="label">${line.label}</span>` : ''}</div>` : ''}
          ${bulk ? (line.qty >= bulk.minQty
            ? html`<div class="live-bulk done">📦 Bulk price unlocked: ${bulk.percent}% off each</div>`
            : html`<div class="live-bulk"><span>Add <b>${bulk.minQty - line.qty}</b> more for ${bulk.percent}% off each</span><div class="bar"><span data-w="${(line.qty / bulk.minQty) * 100}"></span></div></div>`) : ''}
          ${freeOver ? (after >= freeOver
            ? html`<div class="live-ship done">🚚 Free delivery${inCart ? ' with your cart' : ''}</div>`
            : html`<div class="live-ship">🚚 ${money(freeOver - after)} more${inCart ? ' (with your cart)' : ''} for free delivery</div>`) : ''}`);
        const sb = $('#sbTotal'); if (sb) sb.textContent = `${line.qty} × · ${money(line.lineTotal)}`;
      }, 150);
    };
    const setQty = (n) => {
      if (n > max) { toast(`Only ${max} in stock.`, { type: 'warn' }); n = max; }
      const before = qty();
      qIn.value = String(Math.max(1, n));
      if (p.bulk && before < p.bulk.minQty && qty() >= p.bulk.minQty) toast(`🎉 Bulk discount unlocked: ${p.bulk.percent}% off!`);
      updateLive();
    };
    $('#qDec')?.addEventListener('click', () => setQty(qty() - 1));
    $('#qInc')?.addEventListener('click', () => setQty(qty() + 1));
    qIn?.addEventListener('input', () => { if (qIn.value !== '') setQty(Number.parseInt(qIn.value, 10) || 1); });
    qIn?.addEventListener('blur', () => { qIn.value = String(qty()); });
    getQuote().catch(() => null).finally(updateLive);
    // share: the phone's own share sheet, or copy the link
    $('#shareBtn')?.addEventListener('click', async () => {
      const url = `${location.origin}/product/${p.slug}`;
      try {
        if (navigator.share) { await navigator.share({ title: p.name, text: `${p.name} – ${money(pr.price)}`, url }); return; }
        await navigator.clipboard.writeText(url); toast('Link copied ✓ Paste it in WhatsApp or anywhere.');
      } catch { /* closed the share sheet */ }
    });
    // often bought together
    if ($('#bundle')) {
      const pick = () => [p, ...related].filter((it) => $(`[data-bundle="${it.id}"]`)?.checked);
      const drawBundle = () => {
        const chosen = pick();
        $('#bundleTotal').textContent = money(chosen.reduce((a, it) => a + it.pricing.price, 0));
        $('#bundleAdd').textContent = chosen.length > 1 ? `Add all ${chosen.length} to cart` : 'Add to cart';
      };
      $('#bundle').addEventListener('change', drawBundle);
      $('#bundleAdd').addEventListener('click', (e) => {
        const chosen = pick();
        for (const it of chosen) {
          const line = state.cart.find((i) => i.productId === it.id);
          if (line) line.qty = Math.min(999, line.qty + 1); else state.cart.push({ productId: it.id, qty: 1 });
        }
        saveCart(); flyToCart(e.currentTarget, p); setTimeout(() => updateCartCount(true), 600);
        toast(`Added ${chosen.length} items`, { action: 'View cart', onAction: openDrawer });
        getQuote().catch(() => null).finally(updateLive);
      });
      drawBundle();
    }
    $('#addBtn')?.addEventListener('click', (e) => { addToCart(p, qty(), e.currentTarget); getQuote().catch(() => null).finally(updateLive); });
    $('#buyNow')?.addEventListener('click', () => {
      const line = state.cart.find((i) => i.productId === p.id);
      if (line) line.qty = Math.max(line.qty, qty()); else state.cart.push({ productId: p.id, qty: qty() });
      saveCart(); go('/checkout');
    });
    // review
    $('#reviewForm')?.addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.currentTarget; const btn = $('button[type=submit]', f);
      NPI.busy(btn, true);
      try {
        const d = NPI.formData(f);
        await api(`/products/${p.id}/reviews`, { method: 'POST', body: { rating: Number(d.rating), body: d.body } });
        toast('Thank you for your review! ⭐'); render();
      } catch (err) { NPI.showFieldError(f, err); } finally { NPI.busy(btn, false); }
    });
    // simulation, mounted lazily when scrolled near
    if (p.sim !== 'none' && $('#pdpSim')) {
      let destroy = null;
      const io = new IntersectionObserver((ents) => { if (ents[0].isIntersecting) { destroy = NPI_SIMS.mount($('#pdpSim'), p.sim); io.disconnect(); } }, { rootMargin: '200px' });
      io.observe($('#pdpSim'));
      state.cleanup.push(() => { io.disconnect(); destroy?.(); });
    }
    // sticky buy bar once the main buy button scrolls away
    if ($('#buyRow')) {
      const sb = $('#stickyBuy');
      mount(sb, html`<span class="sb-name">${p.name}</span><span class="price" id="sbTotal">${money(pr.price)}</span><button class="btn btn-primary btn-sm" type="button" id="sbAdd">Add to cart</button>`);
      $('#sbAdd').addEventListener('click', (e) => addToCart(p, qty(), e.currentTarget));
      const io2 = new IntersectionObserver((ents) => {
        const show = !ents[0].isIntersecting && ents[0].boundingClientRect.top < 0;
        sb.classList.toggle('show', show); document.body.classList.toggle('has-sticky-buy', show);
      });
      io2.observe($('#buyRow'));
      state.cleanup.push(() => io2.disconnect());
    }
  });

  /* ---------------- CART PAGE ---------------- */
  route(/^\/cart$/, async (app) => {
    setTitle('Your cart'); scrollTop();
    const emptyHTML = () => html`<section class="section"><div class="wrap"><div class="empty"><div class="no-photo">🛒</div><h3>Your cart is empty</h3>
      <p class="muted">${state.wish.length ? `You have ${state.wish.length} saved item${state.wish.length === 1 ? '' : 's'}.` : "Let's find you something good."}</p>
      <div class="row-center">${state.wish.length ? html`<a class="btn btn-dark" href="/account/wishlist" data-link>♥ See saved items</a>` : ''}<a class="btn btn-primary" href="/shop" data-link>Start shopping</a></div></div></div></section>`;
    if (!state.cart.length) { mount(app, emptyHTML()); return; }
    mount(app, html`<div class="page-head"><div class="wrap"><div class="eyebrow">Step 1 of 3</div><h1>Your cart <span class="cart-n" id="cartN"></span></h1></div></div>
      <section class="section-tight"><div class="wrap checkout-layout">
        <div>
          <div class="form-card">
            <div id="cartShip"></div>
            <div id="cartLines" aria-live="polite"></div>
            <div class="cart-tools"><button type="button" class="link-btn" id="clearCart">Empty the cart</button><a class="link-btn" href="/shop" data-link>＋ Add more items</a></div>
          </div>
          <div id="cartSuggest"></div>
        </div>
        <aside class="summary-card" id="cartSummary"></aside>
      </div></section>
      <div class="cart-bar" id="cartBar"><span><span class="muted small">Total</span><b class="mono" id="cartBarTotal"></b></span><a class="btn btn-primary" href="/checkout" data-link>Checkout →</a></div>`);
    document.body.classList.add('has-cart-bar');
    state.cleanup.push(() => document.body.classList.remove('has-cart-bar'));

    const draw = async () => {
      if (!state.cart.length) { mount(app, emptyHTML()); document.body.classList.remove('has-cart-bar'); updateCartCount(); return; }
      $('#cartSummary')?.classList.add('updating');
      const q = await getQuote();
      const count = state.cart.reduce((n, it) => n + it.qty, 0);
      $('#cartN').textContent = `(${count})`;
      mount($('#cartShip'), freeShipHTML(q));
      mount($('#cartLines'), html`${linesHTML(q)}`);
      // "Save for later" beside each Remove.
      $$('#cartLines .line-right').forEach((box) => {
        const id = box.closest('[data-line]').dataset.line;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'line-later'; b.dataset.later = id; b.textContent = '♡ Save for later';
        box.append(b);
      });
      mount($('#cartSummary'), html`<h3>Order summary</h3>${summaryHTML(q)}
        ${q.savings > 0 ? html`<div class="saving-note">🎉 You save ${money(q.savings)} on this order</div>` : ''}
        <a class="btn btn-primary btn-lg btn-block" href="/checkout" data-link>Checkout securely →</a>
        <div class="pay-icons" aria-label="Ways to pay"><span>💵 Cash on delivery</span><span>🏦 Bank transfer</span></div>
        <div class="secure-note">🔒 Prices are confirmed by our server at checkout</div>`);
      $('#cartBarTotal').textContent = money(q.total);
      $('#cartSummary').classList.remove('updating');
      wire($('#cartLines'));
      updateCartCount();
    };
    wireCartLines($('#cartLines'), draw);
    $('#cartLines').addEventListener('click', (e) => {
      const b = e.target.closest('[data-later]'); if (!b) return;
      const id = Number(b.dataset.later);
      const removed = state.cart.find((i) => i.productId === id);
      state.cart = state.cart.filter((i) => i.productId !== id); saveCart();
      const wasSaved = state.wish.includes(id);
      if (!wasSaved) { state.wish.push(id); saveWish(); }
      toast('Saved for later ♥', { action: 'Undo', onAction: () => { state.cart.push(removed); saveCart(); if (!wasSaved) { state.wish = state.wish.filter((w) => w !== id); saveWish(); } draw(); } });
      draw();
    });
    $('#clearCart').addEventListener('click', () => {
      const before = state.cart.map((i) => ({ ...i }));
      state.cart = []; saveCart(); draw();
      toast('Cart emptied', { action: 'Undo', ms: 6000, onAction: () => { state.cart = before; saveCart(); go('/cart', { replace: true }); } });
    });
    await draw();

    // "You may also need": other items from the same shelves.
    try {
      const all = await catalog();
      const inCart = new Set(state.cart.map((i) => i.productId));
      const cats = new Set(all.filter((p) => inCart.has(p.id)).map((p) => p.category?.id));
      const ideas = all.filter((p) => !inCart.has(p.id) && cats.has(p.category?.id) && p.stock.status !== 'out')
        .sort((x, y) => y.sold - x.sold).slice(0, 4);
      if (ideas.length && $('#cartSuggest')) {
        mount($('#cartSuggest'), html`<div class="section-head suggest-head"><div><div class="eyebrow">Often added</div><h2>You may also need</h2></div></div><div class="grid compact">${ideas.map(productCard)}</div>`);
        wire($('#cartSuggest'));
        $('#cartSuggest').addEventListener('click', (e) => { if (e.target.closest('[data-add]')) setTimeout(draw, 50); });
      }
    } catch { /* suggestions are optional */ }
  });

  /* ---------------- CHECKOUT ---------------- */
  route(/^\/checkout$/, async (app) => {
    setTitle('Checkout'); scrollTop();
    if (!state.cart.length) { go('/cart', { replace: true }); return; }
    if (!state.user) {
      mount(app, html`<section class="section"><div class="wrap form-narrow"><div class="steps"><span class="done">Cart</span><span class="now">Account</span><span>Details</span></div>
        <div class="form-card center"><h2>Almost there!</h2><p class="muted">Log in or create a free account so you can track your order and reorder in one tap.</p>
        <a class="btn btn-primary btn-lg btn-block" href="/register?next=/checkout" data-link>Create account (30 sec)</a><br>
        <a class="btn btn-ghost-dark btn-block" href="/login?next=/checkout" data-link>I already have an account</a></div></div></section>`);
      return;
    }
    if (state.store.settings.allow_orders !== '1') {
      mount(app, html`<section class="section"><div class="wrap"><div class="empty"><h3>Online ordering is paused</h3><p class="muted">Please call or WhatsApp us to order.</p><a class="btn btn-primary" href="/contact" data-link>Contact us</a></div></div></section>`);
      return;
    }
    const q = await getQuote();
    const saved = NPI.store.get('npi_ship', {});
    const u = state.user;
    const CITIES = ['Karachi', 'Lahore', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan', 'Gujranwala', 'Sargodha', 'Sialkot', 'Peshawar', 'Quetta',
      'Hyderabad', 'Bahawalpur', 'Sukkur', 'Abbottabad', 'Gujrat', 'Sahiwal', 'Jhang', 'Sheikhupura', 'Rahim Yar Khan', 'Mardan', 'Okara', 'Kasur', 'Dera Ghazi Khan', 'Mianwali', 'Khushab', 'Bhalwal'];
    mount(app, html`<div class="page-head"><div class="wrap"><div class="eyebrow">Last step</div><h1>Checkout</h1></div></div>
      <section class="section-tight"><div class="wrap checkout-layout">
        <form class="form-card" id="coForm" novalidate>
          <div class="steps"><a class="done" href="/cart" data-link>Cart</a><span class="done">Account</span><span class="now" aria-current="step">Details</span></div>
          <h3>Delivery details <span class="co-progress" id="coProgress" aria-live="polite"></span></h3><br>
          <div class="field-row">
            <div class="field" data-check="name"><label for="coName">Full name</label><input id="coName" name="name" required maxlength="80" autocomplete="name" value="${saved.name || u.name}"><span class="field-msg"></span></div>
            <div class="field" data-check="phone"><label for="coPhone">Phone / WhatsApp</label><input id="coPhone" name="phone" required maxlength="20" inputmode="tel" autocomplete="tel" placeholder="0300 1234567" value="${saved.phone || u.phone || ''}"><span class="field-msg">We send order updates here on WhatsApp.</span></div>
          </div>
          <div class="field" data-check="city"><label for="coCity">City</label><input id="coCity" name="city" required maxlength="60" autocomplete="address-level2" list="coCities" value="${saved.city || ''}"><datalist id="coCities">${CITIES.map((c) => html`<option value="${c}"></option>`)}</datalist><span class="field-msg"></span></div>
          <div class="field" data-check="address"><label for="coAddr">Full address</label><textarea id="coAddr" name="address" required maxlength="300" autocomplete="street-address" placeholder="House / shop no, street, area, nearby landmark">${saved.address || ''}</textarea><span class="field-msg"></span></div>
          <details class="co-notes" ${saved.notes ? 'open' : ''}><summary>Add a note for the shop (optional)</summary>
            <div class="field"><label for="coNotes" class="sr-only">Order notes</label><textarea id="coNotes" name="notes" maxlength="500" placeholder="Delivery time, company name for invoice…"></textarea><span class="field-msg" id="notesCount">0 / 500</span></div></details>
          <h3>Payment</h3><br>
          <div class="pay-options" role="radiogroup" aria-label="Payment">
            <label class="pay-option"><input type="radio" name="payment" value="cod" checked><div><b>💵 Cash on delivery</b><span>Pay in cash when your order arrives.</span></div></label>
            <label class="pay-option"><input type="radio" name="payment" value="bank"><div><b>🏦 Bank transfer</b><span>Our account details are shown after you place the order. Use the order number as reference.</span></div></label>
          </div>
          <label class="remember"><input type="checkbox" id="coRemember" ${saved.name ? 'checked' : ''}> Remember my delivery details on this device</label>
          <button class="btn btn-primary btn-lg btn-block" type="submit" id="placeBtn"></button>
          <div class="secure-note">🔒 Your details are sent securely and only used for this delivery.</div>
        </form>
        <aside class="summary-card" id="coSummary" aria-label="Your order"></aside>
      </div></section>`);

    // Order summary: quantities can still be changed here; prices are re-checked by the server.
    const drawSummary = (quote) => {
      if (!state.cart.length) { go('/cart', { replace: true }); return; }
      const count = state.cart.reduce((a, i) => a + i.qty, 0);
      mount($('#coSummary'), html`<h3>Your order <span class="muted small">(${count} item${count === 1 ? '' : 's'})</span></h3>${freeShipHTML(quote)}${linesHTML(quote)}${summaryHTML(quote)}`);
      $('#placeBtn').textContent = `Place order · ${money(quote.total)}`;
    };
    drawSummary(q);
    let reQuote = null;
    wireCartLines($('#coSummary'), () => {
      clearTimeout(reQuote);
      $('#coSummary').classList.add('updating');
      reQuote = setTimeout(async () => {
        try { drawSummary(await getQuote()); } finally { $('#coSummary')?.classList.remove('updating'); }
      }, 200);
    });

    // Checks while typing: a tick when a box is right, a plain message when not.
    const f = $('#coForm');
    const digits = (v) => v.replace(/[^0-9]/g, '');
    const CHECKS = {
      name: (v) => (v.trim().length >= 3 ? '' : 'Please write your full name.'),
      phone: (v) => {
        const d = digits(v);
        if (/^(?:92|0)?3\d{9}$/.test(d)) return '';
        if (d.length >= 10 && d.length <= 13) return '';
        return 'Write a mobile number like 0300 1234567.';
      },
      city: (v) => (v.trim().length >= 3 ? '' : 'Which city should we deliver to?'),
      address: (v) => (v.trim().length >= 10 ? '' : 'Add house or shop number and street, so the rider can find you.')
    };
    const fieldOf = (name) => f.querySelector(`[data-check="${name}"]`);
    const check = (name, show) => {
      const box = fieldOf(name); const input = box.querySelector('input, textarea');
      const problem = CHECKS[name](input.value);
      if (show || box.classList.contains('touched')) {
        box.classList.toggle('valid', !problem); box.classList.toggle('invalid', Boolean(problem));
        input.setAttribute('aria-invalid', String(Boolean(problem)));
        const msg = box.querySelector('.field-msg');
        if (problem) msg.textContent = problem;
        else if (name === 'phone') msg.textContent = 'We send order updates here on WhatsApp.';
        else msg.textContent = '';
      }
      return !problem;
    };
    const progress = () => {
      const done = Object.keys(CHECKS).filter((n) => !CHECKS[n](fieldOf(n).querySelector('input, textarea').value)).length;
      $('#coProgress').textContent = done === 4 ? '✓ all set' : `${done} of 4 done`;
    };
    for (const name of Object.keys(CHECKS)) {
      const input = fieldOf(name).querySelector('input, textarea');
      input.addEventListener('input', () => { check(name, false); progress(); });
      input.addEventListener('blur', () => {
        if (!input.value.trim()) return;
        fieldOf(name).classList.add('touched');
        if (name === 'phone') {
          // 03001234567 / +923001234567 → 0300 1234567
          const d = digits(input.value);
          const local = d.startsWith('92') && d.length === 12 ? `0${d.slice(2)}` : d;
          if (/^03\d{9}$/.test(local)) input.value = `${local.slice(0, 4)} ${local.slice(4)}`;
        }
        if (name === 'city') {
          const hit = CITIES.find((c) => c.toLowerCase() === input.value.trim().toLowerCase());
          if (hit) input.value = hit;
        }
        check(name, true); progress();
      });
      if (input.value.trim()) { fieldOf(name).classList.add('touched'); check(name, true); }
    }
    progress();
    $('#coNotes').addEventListener('input', (e) => { $('#notesCount').textContent = `${e.target.value.length} / 500`; });

    f.addEventListener('submit', async (e) => {
      e.preventDefault(); const btn = $('#placeBtn');
      const bad = Object.keys(CHECKS).filter((n) => !check(n, true));
      if (bad.length) {
        const first = fieldOf(bad[0]).querySelector('input, textarea');
        first.focus(); first.scrollIntoView({ behavior: NPI.prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        toast(bad.length === 1 ? 'One box needs a look.' : `${bad.length} boxes need a look.`, { type: 'warn' });
        return;
      }
      const d = NPI.formData(f);
      NPI.busy(btn, true, 'Placing order…');
      try {
        if ($('#coRemember').checked) NPI.store.set('npi_ship', { name: d.name, phone: d.phone, city: d.city, address: d.address });
        else NPI.store.set('npi_ship', {});
        const out = await api('/orders', { method: 'POST', body: { ...d, items: state.cart, expectedTotal: state.lastQuote?.total } });
        state.cart = []; saveCart();
        go(`/order/${out.code}?new=1`, { replace: true });
      } catch (err) {
        NPI.busy(btn, false);
        if (err.status === 409) {
          // Prices or stock changed: show the new summary right here, keep what was typed.
          toast(err.message, { type: 'warn', ms: 6000 });
          drawSummary(err.data?.quote ? (state.lastQuote = err.data.quote) : await getQuote());
          $('#coSummary').classList.add('just-updated');
          return;
        }
        NPI.showFieldError(f, err);
      }
    });
  });

  /* ---------------- ORDER DETAIL ---------------- */
  const STEPS = [['pending', 'Placed', '📝'], ['confirmed', 'Confirmed', '✔'], ['shipped', 'Shipped', '🚚'], ['delivered', 'Delivered', '📦']];
  function trackerHTML(status) {
    if (status === 'cancelled') return html`<p class="status status-cancelled">This order was cancelled</p>`;
    const idx = STEPS.findIndex((s) => s[0] === status);
    return html`<div class="tracker">${STEPS.map(([, label, icon], i) => html`<div class="tracker-step ${i <= idx ? 'done' : ''} ${i === idx ? 'now' : ''}"><div class="dot">${i <= idx ? icon : ''}</div>${label}</div>`)}</div>`;
  }
  function confetti() {
    if (NPI.prefersReducedMotion()) return;
    const colors = ['#FFC72C', '#7AB51D', '#15171A', '#E8B730', '#0F6B4A'];
    for (let i = 0; i < 90; i++) {
      const c = document.createElement('div'); c.className = 'confetti';
      c.style.left = `${Math.random() * 100}vw`; c.style.background = colors[i % colors.length];
      c.style.animationDelay = `${Math.random() * 0.6}s`; c.style.animationDuration = `${2 + Math.random() * 1.6}s`;
      document.body.append(c); setTimeout(() => c.remove(), 4500);
    }
  }
  route(/^\/order\/([A-Z0-9-]+)$/, async (app, [code], query) => {
    const { order: o, bank } = await api(`/orders/${encodeURIComponent(code)}`);
    setTitle(`Order ${o.code}`); scrollTop();
    const isNew = query.get('new') === '1';
    mount(app, html`<section class="section"><div class="wrap form-narrow">
      ${isNew ? html`<div class="success-hero"><div class="check">✓</div><h1>Order placed!</h1><p class="muted">Thank you, ${o.customer.name.split(' ')[0]}! We'll call you on <b>${o.customer.phone}</b> to confirm.</p></div>` : html`<div class="crumbs"><a href="/account/orders" data-link>My orders</a> / ${o.code}</div><br>`}
      <div class="form-card">
        <div class="order-top"><span class="order-code">${o.code}</span><span class="status status-${o.status}">${o.status}</span></div>
        <p class="muted">Placed ${NPI.dateTime(o.createdAt)} · ${o.payment === 'cod' ? 'Cash on delivery' : 'Bank transfer'}</p>
        <div id="orderTracker" aria-live="polite">${trackerHTML(o.status)}</div>
        ${bank && o.status !== 'cancelled' ? html`<h4>Bank transfer details</h4><div class="bank-box">${bank}\nReference: ${o.code}</div><br>` : ''}
        ${o.items.map((it) => html`<div class="line"><div class="line-img">${photo(it.image)}</div><div>${it.slug ? html`<a class="line-name" href="/product/${it.slug}" data-link>${it.name}</a>` : html`<span class="line-name">${it.name}</span>`}<div class="line-meta">${it.qty} × ${money(it.unit)} ${it.label ? html`· <span class="label">${it.label}</span>` : ''}</div></div><div class="line-right"><span class="line-total">${money(it.lineTotal)}</span></div></div>`)}
        <br>${summaryHTML(o)}
        <br><p class="muted">Deliver to: ${o.customer.address}, ${o.customer.city}</p>
        <div class="buy-row">
          <button class="btn btn-ghost-dark btn-sm" type="button" id="copyCode">⧉ Copy order number</button>
          ${waNumber() ? html`<a class="btn btn-ghost-dark btn-sm" target="_blank" rel="noopener noreferrer" href="${waLinkFor(`Assalam o Alaikum, about my order ${o.code} (${money(o.total)}).`)}">💬 WhatsApp the shop</a>` : ''}
          ${o.status === 'pending' ? html`<button class="btn btn-ghost-dark btn-sm" type="button" id="cancelOrder">Cancel this order</button>` : ''}
        </div>
      </div><br><a class="btn btn-primary btn-block" href="/shop" data-link>Continue shopping</a>
    </div></section>`);
    if (isNew) { confetti(); history.replaceState({}, '', `/order/${o.code}`); }
    $('#copyCode').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(o.code); toast('Order number copied ✓'); } catch { toast(`Your order number: ${o.code}`); }
    });
    // The order moves on by itself while the page is open (confirmed, shipped, delivered).
    if (!['delivered', 'cancelled'].includes(o.status)) {
      let last = o.status;
      const watch = setInterval(async () => {
        if (document.hidden) return;
        try {
          const { order: n } = await api(`/orders/${encodeURIComponent(o.code)}`);
          if (n.status !== last) {
            last = n.status;
            mount($('#orderTracker'), trackerHTML(n.status));
            $('#orderTracker').classList.add('just-updated');
            toast(`Your order is now: ${n.status === 'pending' ? 'placed' : n.status}`);
            if (['delivered', 'cancelled'].includes(n.status)) clearInterval(watch);
          }
        } catch { /* offline: next minute */ }
      }, 60_000);
      state.cleanup.push(() => clearInterval(watch));
    }
    $('#cancelOrder')?.addEventListener('click', async () => {
      if (!await NPI.confirmBox({ title: 'Cancel this order?', text: 'The items will be released back to stock.', ok: 'Yes, cancel', danger: true })) return;
      try { await api(`/orders/${encodeURIComponent(o.code)}/cancel`, { method: 'POST', body: {} }); toast('Order cancelled'); render(); }
      catch (err) { toast(err.message, { type: 'error' }); }
    });
  });

  /* ---------------- AUTH ---------------- */
  function pwStrength(pw) {
    let s = 0;
    if (pw.length >= 8) s++; if (pw.length >= 12) s++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++; if (/\d/.test(pw)) s++; if (/[^A-Za-z0-9]/.test(pw)) s++;
    return s;
  }
  function wirePw(root) {
    $$('.pw-toggle', root).forEach((b) => b.addEventListener('click', () => {
      const i = b.previousElementSibling; i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? 'Show' : 'Hide';
    }));
    const meter = $('.pw-meter span', root); const inp = $('[data-strength]', root);
    if (meter && inp) {
      inp.addEventListener('input', () => {
        const s = pwStrength(inp.value);
        meter.style.width = `${(s / 5) * 100}%`;
        meter.style.background = ['#D64545', '#D64545', '#C79A1E', '#C79A1E', '#7AB51D', '#5C8A15'][s];
      });
    }
  }
  const safeNext = (q) => { const n = q.get('next') || '/account'; return /^\/[A-Za-z0-9/_?=&-]*$/.test(n) && !n.startsWith('//') ? n : '/account'; };
  async function afterLogin(data, next) {
    state.user = data.user; NPI.setCsrf(data.csrf); updateHeader();
    if (next.startsWith('/admin')) { location.href = '/admin'; return; }
    go(next, { replace: true });
  }

  route(/^\/login$/, async (app, _m, query) => {
    setTitle('Log in'); scrollTop();
    const next = safeNext(query);
    if (state.user) { afterLogin({ user: state.user, csrf: null }, next); return; }
    mount(app, html`<section class="section"><div class="wrap form-narrow">
      <form class="form-card" id="loginForm" novalidate>
        <div class="eyebrow">Welcome back</div><h2>Log in</h2><br>
        <div class="field"><label for="lEmail">Email</label><input id="lEmail" name="email" type="email" required autocomplete="email" maxlength="254"></div>
        <div class="field"><label for="lPw">Password</label><div class="pw-wrap"><input id="lPw" name="password" type="password" required autocomplete="current-password" maxlength="128"><button type="button" class="pw-toggle">Show</button></div></div>
        <button class="btn btn-primary btn-lg btn-block" type="submit">Log in</button>
        <p class="auth-switch">New here? <a href="/register?next=${encodeURIComponent(next)}" data-link>Create a free account</a></p>
      </form></div></section>`);
    wirePw(app);
    $('#lEmail').focus();
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.currentTarget; const btn = $('button[type=submit]', f);
      NPI.busy(btn, true);
      try { await afterLogin(await api('/auth/login', { method: 'POST', body: NPI.formData(f) }), next); toast(`Welcome back, ${state.user.name.split(' ')[0]}!`); }
      catch (err) { NPI.showFieldError(f, err); NPI.busy(btn, false); }
    });
  });

  route(/^\/register$/, async (app, _m, query) => {
    setTitle('Create account'); scrollTop();
    const next = safeNext(query);
    mount(app, html`<section class="section"><div class="wrap form-narrow">
      <form class="form-card" id="regForm" novalidate>
        <div class="eyebrow">Join ${state.store.settings.store_name}</div><h2>Create account</h2>
        <p class="muted">Track orders, save your wishlist and check out faster.</p>
        <div class="field"><label for="rName">Full name</label><input id="rName" name="name" required autocomplete="name" maxlength="80"></div>
        <div class="field"><label for="rEmail">Email</label><input id="rEmail" name="email" type="email" required autocomplete="email" maxlength="254"></div>
        <div class="field"><label for="rPhone">Phone (optional)</label><input id="rPhone" name="phone" inputmode="tel" autocomplete="tel" maxlength="30"></div>
        <div class="field"><label for="rPw">Password</label><div class="pw-wrap"><input id="rPw" name="password" type="password" required autocomplete="new-password" minlength="8" maxlength="128" data-strength><button type="button" class="pw-toggle">Show</button></div>
          <div class="pw-meter"><span></span></div><span class="hint">At least 8 characters with letters and numbers.</span></div>
        <button class="btn btn-primary btn-lg btn-block" type="submit">Create my account</button>
        <p class="auth-switch">Already have an account? <a href="/login?next=${encodeURIComponent(next)}" data-link>Log in</a></p>
      </form></div></section>`);
    wirePw(app);
    $('#regForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.currentTarget; const btn = $('button[type=submit]', f);
      NPI.busy(btn, true);
      try { await afterLogin(await api('/auth/register', { method: 'POST', body: NPI.formData(f) }), next); toast('Account created. Welcome! 🎉'); }
      catch (err) { NPI.showFieldError(f, err); NPI.busy(btn, false); }
    });
  });

  /* ---------------- ACCOUNT ---------------- */
  function accountShell(app, active, content) {
    mount(app, html`<div class="page-head"><div class="wrap"><div class="eyebrow">My account</div><h1>Hi, ${state.user.name.split(' ')[0]}</h1></div></div>
      <section class="section-tight"><div class="wrap account-layout">
        <nav class="account-nav" aria-label="My account">
          <a href="/account" data-link class="${active === 'home' ? 'active' : ''}">🏠 Overview</a>
          <a href="/account/orders" data-link class="${active === 'orders' ? 'active' : ''}">📦 My orders</a>
          <a href="/account/shop" data-link class="${active === 'shop' ? 'active' : ''}">🧾 Shop account &amp; bills</a>
          <a href="/account/wishlist" data-link class="${active === 'wishlist' ? 'active' : ''}">♥ Wishlist</a>
          <a href="/account/profile" data-link class="${active === 'profile' ? 'active' : ''}">👤 Profile &amp; password</a>
          ${state.user.role === 'owner' ? html`<a href="/admin">⚙ Owner dashboard</a>` : ''}
          <button type="button" id="logoutBtn">↪ Log out</button>
        </nav>
        <div id="accountMain">${content}</div>
      </div></section>`);
    $('#logoutBtn').addEventListener('click', logout);
  }
  async function logout() {
    try { await api('/auth/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
    state.user = null; NPI.setCsrf(null); updateHeader(); toast('Logged out. See you soon!'); go('/');
  }

  const ORDER_STEP = { pending: 1, confirmed: 2, shipped: 3, delivered: 4, cancelled: 0 };
  const orderAgain = async (o) => {
    const all = await catalog();
    let added = 0; let missing = 0;
    for (const it of o.items) {
      const p = all.find((x) => x.id === it.productId);
      if (!p || p.stock.status === 'out') { missing++; continue; }
      const line = state.cart.find((i) => i.productId === p.id);
      if (line) line.qty = Math.min(999, line.qty + it.qty); else state.cart.push({ productId: p.id, qty: it.qty });
      added++;
    }
    saveCart(); updateCartCount(true);
    if (!added) { toast('These items are not available right now.', { type: 'warn' }); return; }
    toast(`Added ${added} item${added === 1 ? '' : 's'} to your cart${missing ? ` (${missing} not available)` : ''}`, { action: 'View cart', onAction: () => go('/cart') });
  };

  route(/^\/account$/, async (app) => {
    if (!state.user) { go('/login?next=/account', { replace: true }); return; }
    setTitle('My account'); scrollTop();
    const u = state.user;
    accountShell(app, 'home', html`<div class="acc-cards" id="accCards">${Array.from({ length: 3 }, () => html`<div class="skel acc-skel"></div>`)}</div>
      <div id="accLatest"></div>`);
    const [{ orders }, shop] = await Promise.all([api('/orders'), api('/shop-account').catch(() => null)]);
    const active = orders.filter((o) => ['pending', 'confirmed', 'shipped'].includes(o.status));
    const spent = orders.filter((o) => o.status !== 'cancelled').reduce((a, o) => a + o.total, 0);
    const bal = shop?.linked ? shop.statement.balance : null;
    mount($('#accCards'), html`
      <a class="acc-card" href="/account/orders" data-link><span class="acc-icon">📦</span><b>${active.length ? `${active.length} on the way` : `${orders.length} order${orders.length === 1 ? '' : 's'}`}</b><span class="muted">${orders.length ? `${money(spent)} spent in total` : 'Nothing ordered yet'}</span></a>
      <a class="acc-card" href="/account/wishlist" data-link><span class="acc-icon">♥</span><b>${state.wish.length} saved</b><span class="muted">${state.wish.length ? 'Ready when you are' : 'Tap ♡ on anything to save it'}</span></a>
      ${shop?.available ? html`<a class="acc-card ${bal > 0 ? 'owes' : ''}" href="/account/shop" data-link><span class="acc-icon">🧾</span>
        <b>${bal === null ? 'Connect shop account' : bal > 0 ? `You owe ${money(bal)}` : bal < 0 ? `Advance ${money(-bal)}` : 'All clear ✓'}</b>
        <span class="muted">${bal === null ? 'See your bills and payments' : 'Bills, payments and installments'}</span></a>`
      : html`<a class="acc-card" href="/account/profile" data-link><span class="acc-icon">👤</span><b>${u.name}</b><span class="muted">${u.phone || u.email}</span></a>`}`);
    const latest = active[0] || orders[0];
    if (latest) {
      const st = ORDER_STEP[latest.status];
      mount($('#accLatest'), html`<h3 class="acc-h">${active.length ? 'Your latest order' : 'Last order'}</h3>
        <div class="order-card"><div class="order-top"><a class="order-code" href="/order/${latest.code}" data-link>${latest.code}</a><span class="status status-${latest.status}">${latest.status}</span></div>
          ${latest.status !== 'cancelled' ? html`<div class="mini-track" role="img" aria-label="Step ${st} of 4">${[1, 2, 3, 4].map((n) => html`<span class="${n <= st ? 'on' : ''}"></span>`)}</div>` : ''}
          <div class="muted">${NPI.date(latest.createdAt)} · ${money(latest.total)} · ${latest.items.map((i) => i.name).join(', ').slice(0, 100)}</div>
          <div class="row-actions"><a class="btn btn-ghost-dark btn-sm" href="/order/${latest.code}" data-link>Details</a><button class="btn btn-primary btn-sm" type="button" id="againLatest">↻ Order again</button></div></div>`);
      $('#againLatest').addEventListener('click', () => orderAgain(latest));
    } else {
      mount($('#accLatest'), html`<div class="empty"><div class="no-photo">🛍</div><h3>Welcome!</h3><p class="muted">Your orders will show here.</p><a class="btn btn-primary" href="/shop" data-link>Start shopping</a></div>`);
    }
  });

  route(/^\/account\/profile$/, async (app) => {
    if (!state.user) { go('/login?next=/account/profile', { replace: true }); return; }
    setTitle('Profile'); scrollTop();
    const u = state.user;
    accountShell(app, 'profile', html`
      <form class="form-card" id="profForm" novalidate><h3>Profile</h3><br>
        <div class="field"><label>Email</label><input value="${u.email}" disabled></div>
        <div class="field-row"><div class="field"><label for="pName">Name</label><input id="pName" name="name" maxlength="80" value="${u.name}"></div>
        <div class="field"><label for="pPhone">Phone</label><input id="pPhone" name="phone" maxlength="30" value="${u.phone || ''}"></div></div>
        <button class="btn btn-primary" type="submit">Save profile</button></form><br>
      <form class="form-card" id="pwForm" novalidate><h3>Change password</h3><br>
        <div class="field"><label for="pwCur">Current password</label><div class="pw-wrap"><input id="pwCur" name="current" type="password" autocomplete="current-password"><button type="button" class="pw-toggle">Show</button></div></div>
        <div class="field"><label for="pwNew">New password</label><div class="pw-wrap"><input id="pwNew" name="next" type="password" autocomplete="new-password" data-strength><button type="button" class="pw-toggle">Show</button></div><div class="pw-meter"><span></span></div></div>
        <button class="btn btn-dark" type="submit">Update password</button>
        <p class="hint">Changing your password signs you out on all other devices.</p></form>`);
    wirePw(app);
    $('#profForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.currentTarget;
      try { const r = await api('/auth/profile', { method: 'PUT', body: NPI.formData(f) }); state.user = { ...state.user, ...r.user }; updateHeader(); toast('Profile saved ✓'); }
      catch (err) { NPI.showFieldError(f, err); }
    });
    $('#pwForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.currentTarget;
      try { await api('/auth/change-password', { method: 'POST', body: NPI.formData(f) }); f.reset(); toast('Password updated ✓'); }
      catch (err) { NPI.showFieldError(f, err); }
    });
  });

  route(/^\/account\/orders$/, async (app) => {
    if (!state.user) { go('/login?next=/account/orders', { replace: true }); return; }
    setTitle('My orders'); scrollTop();
    const { orders } = await api('/orders');
    if (!orders.length) {
      accountShell(app, 'orders', html`<div class="empty"><div class="no-photo">📦</div><h3>No orders yet</h3><p class="muted">Your orders will appear here.</p><a class="btn btn-primary" href="/shop" data-link>Start shopping</a></div>`);
      return;
    }
    const VIEWS = [['all', 'All'], ['active', 'On the way'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled']];
    const inView = (o, v) => v === 'all' || (v === 'active' ? ['pending', 'confirmed', 'shipped'].includes(o.status) : o.status === v);
    accountShell(app, 'orders', html`<div class="orders-tools">
        <div class="seg" role="tablist" aria-label="Show orders">${VIEWS.map(([v, l], i) => html`<button type="button" role="tab" data-view="${v}" aria-selected="${i === 0}">${l} <span class="chip-count">${orders.filter((o) => inView(o, v)).length}</span></button>`)}</div>
        <label><span class="sr-only">Search orders</span><input type="search" id="ordQ" placeholder="Search order number or item…" maxlength="60"></label></div>
      <div id="ordList" aria-live="polite"></div>`);
    let view = 'all';
    const draw = () => {
      const q = $('#ordQ').value.trim().toLowerCase();
      const list = orders.filter((o) => inView(o, view) && (!q || `${o.code} ${o.items.map((i) => i.name).join(' ')}`.toLowerCase().includes(q)));
      mount($('#ordList'), list.length ? html`${list.map((o) => {
        const st = ORDER_STEP[o.status];
        return html`<div class="order-card">
          <div class="order-top"><a class="order-code" href="/order/${o.code}" data-link>${o.code}</a><span class="status status-${o.status}">${o.status}</span></div>
          ${o.status !== 'cancelled' ? html`<div class="mini-track" role="img" aria-label="Step ${st} of 4: ${o.status}">${[1, 2, 3, 4].map((n) => html`<span class="${n <= st ? 'on' : ''}"></span>`)}</div>` : ''}
          <div class="order-thumbs">${o.items.slice(0, 5).map((it) => html`<span class="ot">${photo(it.image)}</span>`)}${o.items.length > 5 ? html`<span class="ot more">+${o.items.length - 5}</span>` : ''}</div>
          <div class="muted">${NPI.date(o.createdAt)} · ${o.items.reduce((a, i) => a + i.qty, 0)} item(s) · <b>${money(o.total)}</b></div>
          <div class="row-actions"><a class="btn btn-ghost-dark btn-sm" href="/order/${o.code}" data-link>Details</a><button class="btn btn-primary btn-sm" type="button" data-again="${o.code}">↻ Order again</button></div>
        </div>`;
      })}` : html`<p class="muted">No orders here.</p>`);
    };
    const onOrders = (e) => {
      const t = e.target.closest('[data-view]');
      if (t) { view = t.dataset.view; $$('[data-view]', app).forEach((b) => b.setAttribute('aria-selected', String(b === t))); draw(); return; }
      const again = e.target.closest('[data-again]');
      if (again) orderAgain(orders.find((o) => o.code === again.dataset.again));
    };
    app.addEventListener('click', onOrders);
    state.cleanup.push(() => app.removeEventListener('click', onOrders));
    $('#ordQ').addEventListener('input', draw);
    draw();
  });

  /* ---------------- SHOP ACCOUNT (RetailOS: balance, bills, payments) ---------------- */
  const SHOP_STEPS = ['open', 'confirmed', 'dispatched', 'delivered'];
  const SHOP_STEP_TEXT = { open: 'Received', confirmed: 'Confirmed', dispatched: 'On the way', delivered: 'Delivered', fulfilled: 'Ready for pickup', cancelled: 'Cancelled' };
  const shortDay = (iso) => NPI.date(Date.parse(iso));

  function shopAccountHTML(d) {
    const s = d.statement;
    const balance = s.balance > 0 ? html`<div class="k-label">You owe</div><div class="k-value">${money(s.balance)}</div>`
      : s.balance < 0 ? html`<div class="k-label">Advance with the shop</div><div class="k-value">${money(-s.balance)}</div>`
        : html`<div class="k-label">Your account</div><div class="k-value">All clear ✓</div>`;
    const plans = s.plans.map((p) => html`<div class="list-row"><span class="spacer"><b>Installments (${p.frequency})</b>
      <div class="muted">Paid ${money(p.paid)} of ${money(p.financed)}${p.overdue > 0 ? html` · <b>overdue ${money(p.overdue)}</b>` : ''}</div></span>
      <span>${p.next_due ? `Next ${money(p.next_due.amount)} on ${p.next_due.date}` : 'Completed'}</span></div>`);
    const bills = d.bills.length ? d.bills.map((b) => html`<details class="bill">
        <summary><span class="order-code">${b.number}</span><span class="muted">${shortDay(b.occurred_at)}</span><b>${money(b.total)}</b>
          <span class="status ${b.remaining > 0 ? 'status-pending' : 'status-delivered'}">${b.remaining > 0 ? `Owed ${money(b.remaining)}` : 'Paid'}</span></summary>
        <table class="bill-lines"><tbody>${b.lines.map((l) => html`<tr><td>${l.quantity} ${l.unit}</td><td>${l.description}</td><td class="num">${money(l.amount)}</td></tr>`)}</tbody></table>
        <p class="muted">${b.discount > 0 ? `Discount ${money(b.discount)} · ` : ''}${b.paid_at_sale > 0 ? `Paid at the shop ${money(b.paid_at_sale)} · ` : ''}${b.on_account > 0 ? `On account ${money(b.on_account)}` : ''}</p>
      </details>`) : html`<p class="muted">No bills yet.</p>`;
    const payments = d.payments.length ? d.payments.map((p) => html`<div class="list-row"><span class="spacer"><b class="${p.reversed ? 'struck' : ''}">${money(p.amount)}</b>
        <div class="muted">${shortDay(p.occurred_at)} · ${p.method === 'bank' ? 'Bank / mobile account' : 'Cash'}${p.received_by ? ` · received by ${p.received_by}` : ''}${p.reversed ? ' · cancelled by the shop' : ''}</div></span></div>`)
      : html`<p class="muted">No payments yet.</p>`;
    const orders = d.orders.length ? d.orders.map((o) => {
      const at = SHOP_STEPS.indexOf(o.status);
      return html`<div class="order-card"><div class="order-top"><span class="order-code">Shop order #${o.number}</span><span class="status status-${o.status === 'open' ? 'pending' : o.status === 'dispatched' ? 'shipped' : o.status === 'fulfilled' ? 'confirmed' : o.status}">${SHOP_STEP_TEXT[o.status] || o.status}</span></div>
        <div class="muted">${shortDay(o.created_at)}${o.channel === 'website' ? ' · from this website' : ''}</div>
        ${at >= 0 ? html`<ol class="steps" aria-label="Order is ${SHOP_STEP_TEXT[o.status]}">${SHOP_STEPS.map((st, i) => html`<li class="${i <= at ? 'done' : ''}">${SHOP_STEP_TEXT[st]}</li>`)}</ol>` : ''}
        <div class="muted">${o.lines.map((l) => `${l.quantity} ${l.unit} ${l.description}`).join(', ').slice(0, 160)}</div>
        ${o.status_note ? html`<div class="muted"><i>${o.status === 'cancelled' ? 'Reason: ' : ''}${o.status_note}</i></div>` : ''}</div>`;
    }) : html`<p class="muted">No shop orders yet.</p>`;
    return html`
      <div class="card kpi">${balance}<div class="k-sub">${s.shop_name}${s.wholesale ? ' · wholesale prices' : ''}</div></div>
      ${plans.length ? html`<h3>Installment plans</h3><div class="list">${plans}</div>` : ''}
      <h3>Bills</h3><div class="bills">${bills}</div>
      <h3>Payments</h3><div class="list">${payments}</div>
      <h3>Shop orders</h3>${orders}
      <p class="muted small">Shown from ${s.shop_name}'s own records. <button type="button" class="btn btn-sm btn-ghost" id="unlinkShop">Disconnect this account</button></p>`;
  }

  function shopLinkHTML(d) {
    return html`<form class="form-card" id="shopLink" novalidate>
      <h3>See your bills and payments</h3>
      <p class="muted">If you buy from our shop on account or on installments, connect it here. We send a 6-digit code on WhatsApp to the phone number the shop has for you.</p>
      <div class="field"><label for="slPhone">Phone number registered with the shop</label>
        <input id="slPhone" name="phone" inputmode="tel" autocomplete="tel" maxlength="30" required value="${d.phone || ''}"></div>
      <div class="field" id="slCodeField" hidden><label for="slCode">Code from WhatsApp</label>
        <input id="slCode" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}"></div>
      <p class="hint" id="slHint" role="status"></p>
      <button class="btn btn-primary" type="submit" id="slBtn">Send code on WhatsApp</button>
    </form>`;
  }

  route(/^\/account\/shop$/, async (app) => {
    if (!state.user) { go('/login?next=/account/shop', { replace: true }); return; }
    setTitle('Shop account'); scrollTop();
    let d;
    try { d = await api('/shop-account'); }
    catch (err) { accountShell(app, 'shop', html`<div class="empty"><h3>Not reachable right now</h3><p class="muted">${err.message}</p></div>`); return; }
    if (!d.available) {
      accountShell(app, 'shop', html`<div class="empty"><div class="no-photo">🧾</div><h3>Coming soon</h3><p class="muted">Soon you will see your shop bills and payments here.</p></div>`);
      return;
    }
    if (d.linked) {
      accountShell(app, 'shop', shopAccountHTML(d));
      $('#unlinkShop').addEventListener('click', async () => {
        if (!confirm('Disconnect your shop account from this website? You can connect it again with a new code.')) return;
        await api('/shop-account/unlink', { method: 'POST', body: {} });
        toast('Shop account disconnected.');
        render();
      });
      return;
    }
    accountShell(app, 'shop', shopLinkHTML(d));
    const f = $('#shopLink');
    let sent = false;
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#slBtn'); NPI.busy(btn, true);
      const body = NPI.formData(f);
      try {
        if (!sent) {
          await api('/shop-account/code', { method: 'POST', body: { phone: body.phone } });
          sent = true;
          $('#slCodeField').hidden = false; $('#slPhone').readOnly = true; $('#slCode').focus();
          $('#slHint').textContent = 'If this number is registered with the shop, a code is on its way on WhatsApp. It works for 10 minutes.';
          NPI.busy(btn, false);
          btn.textContent = 'Connect my account';
          return;
        } else {
          await api('/shop-account/link', { method: 'POST', body: { phone: body.phone, code: body.code } });
          toast('Shop account connected ✓');
          render();
          return;
        }
      } catch (err) { NPI.showFieldError(f, err); }
      NPI.busy(btn, false);
    });
  });

  route(/^\/account\/wishlist$/, async (app) => {
    setTitle('Wishlist'); scrollTop();
    const all = await catalog();
    const draw = () => {
      const list = all.filter((p) => state.wish.includes(p.id));
      const ready = list.filter((p) => p.stock.status !== 'out');
      const total = ready.reduce((a, p) => a + p.pricing.price, 0);
      const content = list.length ? html`<div class="wish-bar"><span><b>${list.length}</b> saved · ${ready.length} in stock · ${money(total)} together</span>
          ${ready.length ? html`<button class="btn btn-primary btn-sm" type="button" id="wishAll">Add ${ready.length} to cart</button>` : ''}
          <button class="btn btn-ghost-dark btn-sm" type="button" id="wishShare">↗ Share list</button></div>
        <div class="grid" id="wishGrid">${list.map(productCard)}</div>`
        : html`<div class="empty"><div class="no-photo">♡</div><h3>Nothing saved yet</h3><p class="muted">Tap ♡ on anything to save it here.</p><a class="btn btn-primary" href="/shop" data-link>Browse ${noun()}</a></div>`;
      if (state.user) accountShell(app, 'wishlist', content);
      else mount(app, html`<div class="page-head"><div class="wrap"><h1>Wishlist</h1></div></div><section class="section-tight"><div class="wrap">${content}</div></section>`);
      wire(app);
      $('#wishAll')?.addEventListener('click', (e) => {
        for (const p of ready) {
          const line = state.cart.find((i) => i.productId === p.id);
          if (!line) state.cart.push({ productId: p.id, qty: 1 });
        }
        saveCart(); flyToCart(e.currentTarget, ready[0]); setTimeout(() => updateCartCount(true), 600);
        toast(`Added ${ready.length} items to your cart`, { action: 'View cart', onAction: () => go('/cart') });
      });
      $('#wishShare')?.addEventListener('click', async () => {
        const text = list.map((p) => `• ${p.name} – ${money(p.pricing.price)} ${location.origin}/product/${p.slug}`).join('\n');
        try {
          if (navigator.share) await navigator.share({ title: 'My list', text });
          else { await navigator.clipboard.writeText(text); toast('List copied ✓ Paste it in WhatsApp.'); }
        } catch { /* closed */ }
      });
    };
    draw();
    // Un-saving a card takes it off this page (with Undo).
    const onWish = (e) => {
      const b = e.target.closest('[data-wish]'); if (!b) return;
      const id = Number(b.dataset.wish);
      setTimeout(() => {
        if (state.wish.includes(id)) return;
        const card = b.closest('.card');
        card?.classList.add('leaving');
        setTimeout(draw, 250);
        toast('Removed from saved', { action: 'Undo', onAction: () => { state.wish.push(id); saveWish(); draw(); } });
      }, 0);
    };
    app.addEventListener('click', onWish);
    state.cleanup.push(() => app.removeEventListener('click', onWish));
  });

  /* ---------------- ABOUT / CONTACT ---------------- */
  route(/^\/about$/, async (app) => {
    setTitle('About us'); scrollTop();
    const S = state.store.settings;
    mount(app, html`<div class="page-head"><div class="wrap"><div class="eyebrow">About ${S.store_name}</div><h1>Two philosophies. One toolbox.</h1></div></div>
      <section class="section"><div class="wrap"><p class="prose">${S.about_text}</p></div></section>
      <section class="section section-dark"><div class="wrap why-grid">
        <div class="why"><div class="why-icon">🎯</div><h3>Precision</h3><p>Tools that fit the fastener properly, every time.</p></div>
        <div class="why"><div class="why-icon">💪</div><h3>Durability</h3><p>Built for daily site work, not just weekend jobs.</p></div>
        <div class="why"><div class="why-icon">🤝</div><h3>Service</h3><p>Fast quotes, honest advice, quick delivery.</p></div>
      </div></section>`);
  });

  route(/^\/contact$/, async (app) => {
    setTitle('Contact & wholesale'); scrollTop();
    const S = state.store.settings;
    const wa = S.contact_whatsapp?.replace(/[^0-9]/g, '');
    mount(app, html`<div class="page-head"><div class="wrap"><div class="eyebrow">Contact</div><h1>Get a trade quote.</h1><p>Tell us what you need and in what quantity. We reply within one business day.</p></div></div>
      <section class="section"><div class="wrap contact-grid">
        <div class="contact-info">
          ${S.contact_phone ? html`<a href="tel:${S.contact_phone.replace(/[^0-9+]/g, '')}"><span class="ci-icon">📞</span><div><b>Call us</b><div class="mono">${S.contact_phone}</div></div></a>` : ''}
          ${wa ? html`<a href="https://wa.me/${wa}" target="_blank" rel="noopener noreferrer"><span class="ci-icon">💬</span><div><b>WhatsApp</b><div class="mono">${S.contact_whatsapp}</div></div></a>` : ''}
          ${S.contact_email ? html`<a href="mailto:${S.contact_email}"><span class="ci-icon">✉</span><div><b>Email</b><div class="mono">${S.contact_email}</div></div></a>` : ''}
          ${S.address ? html`<div><span class="ci-icon">📍</span><div><b>Visit</b><div>${S.address}</div></div></div>` : ''}
        </div>
        <form class="form-card" id="contactForm" novalidate>
          <div class="field-row"><div class="field"><label for="cName">Your name</label><input id="cName" name="name" required maxlength="80" value="${state.user?.name || ''}"></div>
          <div class="field"><label for="cCompany">Company (optional)</label><input id="cCompany" name="company" maxlength="120"></div></div>
          <div class="field-row"><div class="field"><label for="cEmail">Email</label><input id="cEmail" name="email" type="email" required maxlength="254" value="${state.user?.email || ''}"></div>
          <div class="field"><label for="cPhone">Phone</label><input id="cPhone" name="phone" maxlength="30" inputmode="tel"></div></div>
          <div class="field"><span class="label">What is it about?</span><div class="seg" id="cTopics">
            ${[['Trade quote', 'Please quote for:\n- \nQuantity: \nDeliver to: '], ['Bulk order', 'I want to order in bulk:\n- \nNeeded by: '], ['Product question', 'Question about: \n'], ['Delivery', 'About my delivery (order number): ']].map(([t]) => html`<button type="button" data-topic="${t}" aria-pressed="false">${t}</button>`)}</div></div>
          <div class="field"><label for="cBody">What do you need?</label><textarea id="cBody" name="body" required maxlength="3000" placeholder="e.g. 50 × 25ft tape measures, 20 × claw hammers, delivered to Lahore"></textarea><span class="field-msg" id="cCount">0 / 3000</span></div>
          <div class="hp" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off"></label></div>
          <button class="btn btn-primary btn-lg btn-block" type="submit">Send enquiry</button>
          ${wa ? html`<button class="btn btn-ghost-dark btn-block" type="button" id="cWa">💬 Send on WhatsApp instead</button>` : ''}
        </form>
      </div></section>`);
    const TOPICS = { 'Trade quote': 'Please quote for:\n- \nQuantity: \nDeliver to: ', 'Bulk order': 'I want to order in bulk:\n- \nNeeded by: ', 'Product question': 'Question about: \n', Delivery: 'About my delivery (order number): ' };
    const body = $('#cBody');
    const count = () => { $('#cCount').textContent = `${body.value.length} / 3000`; };
    body.addEventListener('input', count);
    $('#cTopics').addEventListener('click', (e) => {
      const b = e.target.closest('[data-topic]'); if (!b) return;
      $$('[data-topic]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      if (!body.value.trim() || Object.values(TOPICS).some((t) => body.value.startsWith(t.split('\n')[0]))) body.value = TOPICS[b.dataset.topic];
      body.focus(); body.setSelectionRange(body.value.indexOf('\n') > 0 ? body.value.indexOf('\n') : body.value.length, body.value.indexOf('\n') > 0 ? body.value.indexOf('\n') : body.value.length);
      count();
    });
    $('#cWa')?.addEventListener('click', () => {
      const d = NPI.formData($('#contactForm'));
      const text = [d.body, '', d.name, d.company, d.phone].filter((x) => x !== undefined).join('\n').trim();
      window.open(`https://wa.me/${wa}?text=${encodeURIComponent(text || 'Assalam o Alaikum')}`, '_blank', 'noopener');
    });
    $('#contactForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.currentTarget; const btn = $('button[type=submit]', f);
      NPI.busy(btn, true);
      try {
        await api('/contact', { method: 'POST', body: NPI.formData(f) });
        mount(f, html`<div class="success-hero"><div class="check">✓</div><h2>Message sent!</h2><p class="muted">Thank you. We'll get back to you within one business day.</p></div>`);
      } catch (err) { NPI.showFieldError(f, err); NPI.busy(btn, false); }
    });
  });

  route(/.*/, async (app) => {
    setTitle('Not found');
    mount(app, html`<section class="section"><div class="wrap"><div class="empty"><div class="no-photo">📏</div><h3>This page is not level</h3><p class="muted">We couldn't find that page.</p><a class="btn btn-primary" href="/" data-link>Go home</a></div></div></section>`);
  });

  /* ============================================================
     header: search suggestions, account, owner shortcut
     ============================================================ */
  function highlight(text, q) {
    const terms = q.trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!terms.length) return text;
    const re = new RegExp(`(${terms.join('|')})`, 'ig');
    return text.split(re).map((part, i) => (i % 2 ? html`<mark>${part}</mark>` : part));
  }
  (function search() {
    const input = $('#searchInput'); const box = $('#suggestBox');
    let timer = null; let seq = 0; let hl = -1;
    const close = () => { box.hidden = true; hl = -1; };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { close(); return; }
      timer = setTimeout(async () => {
        const my = ++seq;
        try {
          const { products, total } = await api(`/products?q=${encodeURIComponent(q)}&limit=6`);
          if (my !== seq) return;
          remember(products);
          mount(box, products.length
            ? html`${products.map((p) => html`<a href="/product/${p.slug}" data-link role="option">${visual(p)}<div><div class="s-name">${highlight(p.name, q)}</div><div class="s-price">${money(p.pricing.price)}${p.pricing.onSale ? ` · −${p.pricing.savePercent}%` : ''}</div></div></a>`)}
              <a class="s-all" href="/shop?q=${encodeURIComponent(q)}" data-link>See all ${total} result${total === 1 ? '' : 's'} →</a>`
            : html`<a class="s-all" href="/shop" data-link>No matches. Browse all tools →</a>`);
          box.hidden = false; hl = -1;
        } catch { close(); }
      }, 180);
    });
    input.addEventListener('keydown', (e) => {
      const items = $$('a', box);
      if (box.hidden || !items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        hl = (hl + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items.forEach((a, i) => a.classList.toggle('hl', i === hl));
      } else if (e.key === 'Enter' && hl >= 0) { e.preventDefault(); items[hl].click(); close(); }
      else if (e.key === 'Escape') close();
    });
    box.addEventListener('click', () => { close(); input.blur(); });
    document.addEventListener('click', (e) => { if (!e.target.closest('#searchForm')) close(); });
    $('#searchForm').addEventListener('submit', (e) => {
      e.preventDefault(); close();
      const q = input.value.trim();
      go(q ? `/shop?q=${encodeURIComponent(q)}` : '/shop');
    });
  })();

  function updateHeader() {
    const u = state.user;
    $('#accountBtn').href = u ? '/account/orders' : '/login';
    $('#accountLbl').textContent = u ? u.name.split(' ')[0] : 'Log in';
    $('#ownerBtn').hidden = u?.role !== 'owner';
  }

  /** Black or white text, whichever reads better on the brand colour. */
  function textOn(hex) {
    const c = hex.replace('#', '');
    const lin = (i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
    return (L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? '#15171A' : '#FFFFFF';
  }
  /** The brand colour lightened until it reads on the dark header (WCAG 4.5:1). */
  function brandOnDark(hex) {
    const lum = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = (r, g, b) => 0.2126 * lum(r) + 0.7152 * lum(g) + 0.0722 * lum(b);
    const dark = L(0x15, 0x17, 0x1a);
    let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (let k = 0; k < 20 && (L(r, g, b) + 0.05) / (dark + 0.05) < 4.5; k++) {
      r += (255 - r) * 0.15; g += (255 - g) * 0.15; b += (255 - b) * 0.15;
    }
    return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
  }
  const featureOn = (name) => state.store?.settings[`feature_${name}`] !== '0';

  function applyStoreChrome() {
    const S = state.store.settings;
    NPI.setCurrency(S.currency);
    if (/^#[0-9a-fA-F]{6}$/.test(S.brand_color || '')) {
      const root = document.documentElement.style;
      root.setProperty('--yellow', S.brand_color);
      root.setProperty('--yellow-dim', S.brand_color);
      root.setProperty('--on-brand', textOn(S.brand_color));
      root.setProperty('--brand-on-dark', brandOnDark(S.brand_color));
    }
    if (S.logo_url) { $('#brandLogo').src = S.logo_url; }
    $('#brandLogo').alt = `${S.store_name} logo`;
    $('.logo').setAttribute('aria-label', `${S.store_name} home`);
    const noun = S.product_noun || 'products';
    $('#searchInput').placeholder = S.search_hint || `Search ${noun}…`;
    $('#searchLabel').textContent = `Search ${noun}`;
    $('#footAll').textContent = `All ${noun}`;
    // Pages the shop switched off disappear everywhere, also on pages drawn later.
    for (const f of ['finder', 'lab', 'videos']) document.body.classList.toggle(`no-${f}`, !featureOn(f));
    $('#brandName').textContent = S.store_name.toUpperCase();
    $('#brandTag').textContent = S.tagline;
    $('#footName').textContent = S.store_name;
    $('#copy').textContent = `© ${new Date().getFullYear()} ${S.store_name}. All rights reserved.`;
    $('#footContact').textContent = [S.contact_phone, S.contact_email].filter(Boolean).join(' · ');
    const live = state.store.promotions.filter((p) => p.live);
    const an = $('#announce');
    const jumma = live.find((p) => p.theme === 'jumma') || live[0];
    if (jumma) {
      mount(an, html`🟢 <b>${jumma.name} is live!</b> ${jumma.discount_type === 'percent' ? `${jumma.value}% off` : `${money(jumma.value)} off`}, ends in <b data-countdown="${jumma.endsInSec}" data-done="now"></b> · <a href="/deals" data-link>Shop the deal →</a>`);
      an.classList.toggle('jumma-live', jumma.theme === 'jumma'); an.hidden = false;
      NPI.startCountdowns(an);
      if (!$('#navDeals .dot')) $('#navDeals').insertAdjacentHTML('beforeend', '<span class="dot" aria-label="live deal"></span>');
    } else if (S.announcement) { an.textContent = S.announcement; an.hidden = false; }
    const wa = S.contact_whatsapp?.replace(/[^0-9]/g, '');
    if (wa) { $('#waFloat').href = `https://wa.me/${wa}`; $('#waFloat').hidden = false; }
  }

  /* ---------- chrome interactions ---------- */
  $('#cartBtn').addEventListener('click', openDrawer);
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#drawerBackdrop').addEventListener('click', closeDrawer);
  wireCartLines($('#drawerBody'), renderDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  $('#menuToggle').addEventListener('click', () => {
    const n = $('#mainNav'); n.classList.toggle('open');
    $('#menuToggle').setAttribute('aria-expanded', String(n.classList.contains('open')));
  });
  $('#toTop').addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: NPI.prefersReducedMotion() ? 'auto' : 'smooth' });
    $('#app').focus({ preventScroll: true });
  });
  let ticking = false;
  window.addEventListener('scroll', () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      const h = document.documentElement;
      $('#scrollProgress').style.width = `${(h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)) * 100}%`;
      $('#siteHeader').classList.toggle('scrolled', h.scrollTop > 10);
      $('#toTop').classList.toggle('show', h.scrollTop > 900);
      ticking = false;
    });
  }, { passive: true });
  // a deal started or ended while the page is open: refresh prices once
  let refreshing = false;
  document.addEventListener('countdown-end', async () => {
    if (refreshing) return; refreshing = true;
    setTimeout(async () => {
      try { state.store = await api('/store'); applyStoreChrome(); await render(); } finally { refreshing = false; }
    }, 1500);
  });
  // keep cart in sync across tabs
  window.addEventListener('storage', (e) => { if (e.key === 'npi_cart') { state.cart = NPI.store.get('npi_cart', []); updateCartCount(); } });

  /* ---------- boot ---------- */
  (async function boot() {
    try {
      const [me, store] = await Promise.all([api('/auth/me'), api('/store')]);
      state.user = me.user; NPI.setCsrf(me.csrf); state.store = store;
      applyStoreChrome(); updateHeader(); updateCartCount();
      await render();
    } catch (err) {
      mount($('#app'), html`<section class="section"><div class="wrap"><div class="empty"><h3>Can't reach the store</h3><p class="muted">${err.message}</p><button class="btn btn-primary" type="button" id="retry">Try again</button></div></div></section>`);
      $('#retry')?.addEventListener('click', () => location.reload());
    }
  })();
})();
