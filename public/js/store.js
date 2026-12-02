import {
  NOAH_LOGO_URL,
  DEFAULT_CS_PHONE,
  DEFAULT_TRANSFER_PHONE,
  STATUS_META,
  PAYMENT_OPTIONS,
  getPaymentOption,
  escapeHtml,
  safeUrl,
  formatCurrency,
  formatCurrencyHtml,
  formatDateTime,
  copyText,
  createSyncChannel,
  buildWhatsappUrl,
} from './shared.js';

const CART_STORAGE_KEY = 'noah_cart_v1';
const RECENT_ORDERS_KEY = 'noah_recent_order_codes_v1';
const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;

const state = {
  settings: {
    isOpen: true,
    openTime: '10:00',
    closeTime: '23:00',
    customNote: '',
    homeDeliveryFee: 80,
    customerServicePhone: DEFAULT_CS_PHONE,
    transferPhone: DEFAULT_TRANSFER_PHONE,
  },
  products: [],
  categories: [],
  activeCategory: 'all',
  searchQuery: '',
  rackIndex: 0,
  rackCurrentPos: 0,
  rackTargetPos: 0,
  rackRafId: null,
  rackLastFrameTime: 0,
  rackIsDragging: false,
  rackDragStartX: 0,
  rackDragDeltaX: 0,
  rackDragStartPos: 0,
  rackJustDragged: false,
  rackWheelLocked: false,
  cardCarouselIdx: {},
  cart: loadCart(),
  drawerStep: 'cart', // 'cart' | 'checkout' | 'success'
  checkoutForm: {
    customerName: '',
    customerPhone: '',
    deliveryAddress: '',
    notes: '',
    paymentMethod: 'vodafone_cash',
    senderWalletPhone: '',
    receiptImage: '',
  },
  lastCreatedOrder: null,
  recentOrderCodes: loadRecentOrderCodes(),
  orders: [],
  pdp: {
    product: null,
    imageIdx: 0,
    qty: 1,
  },
  isLoadingCatalog: true,
  isSubmittingOrder: false,
};

const syncChannel = createSyncChannel();

// ==================== PERSISTENCE HELPERS ====================
function loadCart() {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCart() {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(state.cart));
  } catch {
    // ignore storage quota errors
  }
  updateHeaderCartBadge();
}

function loadRecentOrderCodes() {
  try {
    const raw = localStorage.getItem(RECENT_ORDERS_KEY);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function addRecentOrderCode(code) {
  if (!code) return;
  const set = new Set([code, ...state.recentOrderCodes]);
  state.recentOrderCodes = Array.from(set).slice(0, 12);
  try {
    localStorage.setItem(RECENT_ORDERS_KEY, JSON.stringify(state.recentOrderCodes));
  } catch {
    // ignore
  }
}

// ==================== TOAST ====================
function showToast(message) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

// ==================== API FETCHERS ====================
async function fetchSettings() {
  try {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    state.settings = {
      ...state.settings,
      ...data,
    };
    renderStoreStatusUI();
    renderFooterDynamic();
    if (!document.getElementById('cart-drawer').classList.contains('hidden')) {
      renderDrawer();
    }
  } catch (err) {
    console.warn('Settings poll failed:', err);
  }
}

async function fetchProducts({ fresh = false } = {}) {
  state.isLoadingCatalog = true;
  const refreshBtn = document.getElementById('refresh-catalog-btn');
  if (refreshBtn) refreshBtn.classList.add('is-loading');
  try {
    const url = fresh ? '/api/products?fresh=1' : '/api/products';
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('فشل تحميل المنتجات');
    const data = await res.json();
    state.products = Array.isArray(data.products) ? data.products : [];
    state.categories = Array.isArray(data.categories) ? data.categories : [];
    state.isLoadingCatalog = false;
    renderCategoryPills();
    renderEditorialRack();
    syncPdpFromPathOnLoad();
  } catch (err) {
    state.isLoadingCatalog = false;
    console.error(err);
    renderEditorialRack();
    showToast('تعذر تحديث الكتالوج، يرجى المحاولة مرة أخرى.');
  } finally {
    if (refreshBtn) refreshBtn.classList.remove('is-loading');
  }
}

async function fetchOrders() {
  try {
    const res = await fetch('/api/orders', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    state.orders = Array.isArray(data.orders) ? data.orders : [];
    const ordersModal = document.getElementById('orders-modal');
    if (ordersModal && !ordersModal.classList.contains('hidden')) {
      renderOrdersModalBody();
    }
  } catch (err) {
    console.warn('Orders poll failed:', err);
  }
}

// ==================== STORE STATUS & FOOTER ====================
function renderStoreStatusUI() {
  const isOpen = Boolean(state.settings.isOpen);
  const closedAlert = document.getElementById('closed-alert-bar');
  const closedPanelWrap = document.getElementById('store-closed-panel-wrap');
  const catalogMain = document.getElementById('catalog-main-section');

  document.getElementById('closed-reopen-time').textContent = state.settings.openTime || '10:00';
  document.getElementById('closed-panel-open-time').textContent = state.settings.openTime || '10:00';
  document.getElementById('closed-panel-close-time').textContent = state.settings.closeTime || '23:00';

  const note = (state.settings.customNote || '').trim();
  const alertNoteWrap = document.getElementById('closed-alert-note-wrap');
  const alertNoteEl = document.getElementById('closed-alert-note');
  const panelNoteEl = document.getElementById('closed-panel-note');

  if (note) {
    alertNoteEl.textContent = note;
    alertNoteWrap.classList.remove('hidden');
    panelNoteEl.textContent = note;
    panelNoteEl.classList.remove('hidden');
  } else {
    alertNoteWrap.classList.add('hidden');
    panelNoteEl.classList.add('hidden');
  }

  if (isOpen) {
    closedAlert.classList.add('hidden');
    closedPanelWrap.classList.add('hidden');
    catalogMain.classList.remove('hidden');
    requestAnimationFrame(() => updateRackGeometry());
  } else {
    closedAlert.classList.remove('hidden');
    closedPanelWrap.classList.remove('hidden');
    catalogMain.classList.add('hidden');
  }
}

function renderFooterDynamic() {
  const csPhone = state.settings.customerServicePhone || DEFAULT_CS_PHONE;
  const phoneEl = document.getElementById('footer-cs-phone');
  if (phoneEl) phoneEl.textContent = csPhone;

  const waHref = buildWhatsappUrl(csPhone, 'مرحباً خدمة عملاء NOAH، أود الاستفسار عن:');
  const waBtn = document.getElementById('footer-whatsapp-btn');
  const waIcon = document.getElementById('footer-wa-icon');
  if (waBtn) waBtn.href = waHref;
  if (waIcon) waIcon.href = waHref;

  const telHref = `tel:${csPhone.replace(/\s+/g, '')}`;
  const phoneIcon = document.getElementById('footer-phone-icon');
  if (phoneIcon) phoneIcon.href = telHref;

  const feeEl = document.getElementById('footer-delivery-fee');
  if (feeEl) feeEl.textContent = formatCurrency(state.settings.homeDeliveryFee);
}

// ==================== EDITORIAL GARMENT RACK (SUITS-RAIL PHYSICS & SVG RAIL) ====================
let rackNodesBuiltKey = '';

function getRackDomRefs() {
  return {
    wrap: document.getElementById('editorial-rack-wrap'),
    rackStage: document.getElementById('rackStage'),
    rackItems: document.getElementById('rackItems'),
    rackRailSvg: document.getElementById('rackRailSvg'),
    railMountLine: document.getElementById('railMountLine'),
    railMountRing: document.getElementById('railMountRing'),
    railMainLine: document.getElementById('railMainLine'),
    railSpecLine: document.getElementById('railSpecLine'),
    railEndCap: document.getElementById('railEndCap'),
    progressCurrent: document.getElementById('progressCurrent'),
    progressTotal: document.getElementById('progressTotal'),
    progressTrack: document.getElementById('progressTrack'),
    progressThumb: document.getElementById('progressThumb'),
  };
}

function getActiveRackProducts() {
  return getFilteredProducts();
}

function buildRackDOM() {
  const { rackItems, progressTrack } = getRackDomRefs();
  if (!rackItems) return;

  const rackProducts = getActiveRackProducts();
  const catalogSignature = rackProducts.map((p) => p.id).join('|');
  if (rackNodesBuiltKey === catalogSignature) return;

  rackItems.innerHTML = '';
  rackProducts.forEach((product, idx) => {
    const item = document.createElement('div');
    item.className = 'rack-suit';
    item.dataset.index = String(idx);
    item.setAttribute('role', 'button');
    item.setAttribute('tabindex', '0');
    item.setAttribute('aria-label', `${product.name} — ${formatCurrency(product.price)}`);

    const imgWrap = document.createElement('div');
    imgWrap.className = 'rack-suit__img-wrap';

    const img = document.createElement('img');
    img.className = 'rack-suit__img';
    img.src = safeUrl(product.primaryImage) || NOAH_LOGO_URL;
    img.alt = product.name;
    img.referrerPolicy = 'no-referrer';
    img.draggable = false;
    img.loading = idx === 0 ? 'eager' : 'lazy';
    img.addEventListener('error', () => {
      img.style.display = 'none';
      if (!imgWrap.querySelector('.suit-fallback')) {
        const fallback = document.createElement('div');
        fallback.className = 'suit-fallback';
        fallback.innerHTML = `
          <span class="suit-fallback__title">${escapeHtml(product.name)}</span>
          <span>${escapeHtml(formatCurrency(product.price))}</span>
        `;
        imgWrap.appendChild(fallback);
      }
    });

    imgWrap.appendChild(img);
    item.appendChild(imgWrap);

    item.addEventListener('click', () => {
      if (state.rackJustDragged) return;
      if (idx === state.rackIndex) {
        openProductModal(rackProducts[idx]);
      } else {
        setRackIndex(idx);
      }
    });

    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (idx === state.rackIndex) {
          openProductModal(rackProducts[idx]);
        } else {
          setRackIndex(idx);
        }
      }
    });

    rackItems.appendChild(item);
  });

  if (progressTrack) {
    progressTrack.querySelectorAll('.vertical-progress__dot').forEach((dot) => dot.remove());
    rackProducts.forEach((product, idx) => {
      const dotBtn = document.createElement('button');
      dotBtn.type = 'button';
      dotBtn.className = 'vertical-progress__dot';
      dotBtn.setAttribute('aria-label', `الانتقال إلى ${product.name}`);
      dotBtn.addEventListener('click', () => setRackIndex(idx));
      progressTrack.appendChild(dotBtn);
    });
  }

  rackNodesBuiltKey = catalogSignature;
}

function startRackAnimation() {
  if (state.rackRafId !== null) return;
  state.rackLastFrameTime = performance.now();

  const tick = (now) => {
    const dt = Math.min(0.05, Math.max(0.004, (now - state.rackLastFrameTime) / 1000));
    state.rackLastFrameTime = now;

    const rackProducts = getActiveRackProducts();
    if (state.rackIsDragging || !state.settings.isOpen || !rackProducts.length) {
      state.rackRafId = null;
      return;
    }

    const diff = state.rackTargetPos - state.rackCurrentPos;
    if (Math.abs(diff) < 0.0006) {
      state.rackCurrentPos = state.rackTargetPos;
      updateRackGeometry();
      state.rackRafId = null;
      return;
    }

    // "التالي" (diff > 0) glides slightly slower; "السابق" (diff < 0) keeps the snappy 10.5 speed
    const rate = diff > 0 ? 5.6 : 10.5;
    const damping = 1 - Math.exp(-rate * dt);
    state.rackCurrentPos += diff * damping;
    updateRackGeometry();
    state.rackRafId = requestAnimationFrame(tick);
  };

  state.rackRafId = requestAnimationFrame(tick);
}

function updateRackGeometry() {
  const refs = getRackDomRefs();
  if (!refs.rackStage || !refs.rackItems || !state.settings.isOpen) return;

  const rackProducts = getActiveRackProducts();
  const n = rackProducts.length;
  if (n === 0) return;

  const rect = refs.rackStage.getBoundingClientRect();
  const stageW = rect.width || 720;
  const stageH = rect.height || 560;
  const isCompact = stageW < 540;

  let suitH = isCompact ? stageH * 0.88 : Math.min(stageH * 0.94, 650);
  let suitW = suitH / 1.54;
  const maxSuitW = isCompact ? stageW * 0.72 : stageW * 0.62;
  if (suitW > maxSuitW) {
    suitW = maxSuitW;
    suitH = suitW * 1.54;
  }

  // Base anchor for active front-most suit
  const baseX = isCompact
    ? Math.max(6, stageW * 0.06)
    : Math.max(12, stageW * 0.05);
  const baseY = Math.max(8, (stageH - suitH) * 0.36);

  // Hook pivot inside the suit card (50% X, 6.5% Y)
  const hook0X = baseX + suitW * 0.5;
  const hook0Y = baseY + suitH * 0.065;

  // Tighter diagonal spacing so suits hang closely along the steel rail
  const availableRight = Math.max(70, stageW - hook0X - suitW * 0.28);
  const visibleCount = Math.min(n, isCompact ? 5 : 7);
  const visibleMaxIdx = Math.max(0, visibleCount - 1);
  const stepCount = Math.max(1, Math.min(visibleMaxIdx, 4));
  const stepX = isCompact
    ? Math.min(28, availableRight / stepCount)
    : Math.min(54, availableRight / stepCount);
  const stepY = stepX * 0.42;

  // Sync SVG rail geometry directly to exact hook coordinates and stage width
  if (refs.rackRailSvg) {
    refs.rackRailSvg.setAttribute('viewBox', `0 0 ${stageW} ${stageH}`);
    const railStartX = Math.max(0, hook0X - stepX * 0.95);
    const railStartY = hook0Y - (hook0X - railStartX) * (stepY / Math.max(stepX, 1));
    const desiredEndX = hook0X + (visibleMaxIdx + 0.85) * stepX;
    const railEndX = Math.min(stageW - 14, desiredEndX);
    const railEndY = hook0Y + ((railEndX - hook0X) / Math.max(stepX, 1)) * stepY;

    const mountX = hook0X + stepX * 0.45;
    const mountY = hook0Y + stepY * 0.45;
    refs.railMountLine?.setAttribute('x1', String(mountX));
    refs.railMountLine?.setAttribute('y1', '0');
    refs.railMountLine?.setAttribute('x2', String(mountX));
    refs.railMountLine?.setAttribute('y2', String(mountY));
    refs.railMountRing?.setAttribute('cx', String(mountX));
    refs.railMountRing?.setAttribute('cy', String(mountY));

    refs.railMainLine?.setAttribute('x1', String(railStartX));
    refs.railMainLine?.setAttribute('y1', String(railStartY));
    refs.railMainLine?.setAttribute('x2', String(railEndX));
    refs.railMainLine?.setAttribute('y2', String(railEndY));

    refs.railSpecLine?.setAttribute('x1', String(railStartX));
    refs.railSpecLine?.setAttribute('y1', String(railStartY - 2));
    refs.railSpecLine?.setAttribute('x2', String(railEndX));
    refs.railSpecLine?.setAttribute('y2', String(railEndY - 2));

    refs.railEndCap?.setAttribute('cx', String(railEndX));
    refs.railEndCap?.setAttribute('cy', String(railEndY));
  }

  const pos = state.rackCurrentPos;
  const suitNodes = refs.rackItems.querySelectorAll('.rack-suit');

  suitNodes.forEach((node) => {
    const idx = Number(node.dataset.index);
    let rel = (((idx - pos) % n) + n) % n;
    if (rel >= n - 0.5) {
      rel -= n;
    }

    const isActive = idx === state.rackIndex;
    node.style.setProperty('--suit-base-x', `${baseX}px`);
    node.style.setProperty('--suit-base-y', `${baseY}px`);
    node.style.setProperty('--suit-w', `${suitW}px`);
    node.style.setProperty('--suit-h', `${suitH}px`);

    const pivotRel = -0.38;
    const totalWrapSpan = 0.5 + pivotRel + 0.5;

    if (rel >= pivotRel && rel < 0) {
      // Phase 1: Glide left smoothly to clear the advancing next suit
      const u = -rel / -pivotRel;
      const e = u * u * (3 - 2 * u);
      const tx = -e * (suitW * 0.78);
      const ty = e * 14;
      const scale = 1 - e * 0.14;
      node.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      node.style.opacity = '1';
      node.style.zIndex = String(n * 100 + 50);
      node.style.pointerEvents = 'auto';
    } else if (rel < pivotRel || rel > n - 1) {
      // Phase 2: Loop cleanly BEHIND the stack to/from the back of the visible rail
      const dist =
        rel < pivotRel
          ? pivotRel - rel
          : 0.5 + pivotRel + (n - 0.5 - rel);
      const w = Math.max(0, Math.min(1, dist / totalWrapSpan));
      const ew = w * w * (3 - 2 * w);

      const txStart = -(suitW * 0.78);
      const tyStart = 14;
      const scaleStart = 0.86;

      const txEnd = visibleMaxIdx * stepX;
      const tyEnd = visibleMaxIdx * stepY;
      const scaleEnd = Math.pow(0.91, visibleMaxIdx);

      const tx = txStart + (txEnd - txStart) * ew;
      const ty = tyStart + (tyEnd - tyStart) * ew;
      const scale = scaleStart + (scaleEnd - scaleStart) * ew;

      node.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      node.style.opacity = n > visibleCount ? String(Math.max(0, 1 - ew)) : '1';
      node.style.zIndex = '10';
      node.style.pointerEvents = 'none';
    } else if (rel > visibleMaxIdx) {
      // Suits queued further back along large catalogs stay tucked behind the visible end
      const overflow = rel - visibleMaxIdx;
      const tx = Math.min(visibleMaxIdx + 0.4, rel) * stepX;
      const ty = Math.min(visibleMaxIdx + 0.4, rel) * stepY;
      const scale = Math.pow(0.91, Math.min(visibleMaxIdx + 0.4, rel));
      const fade = overflow < 0.7 ? Math.max(0, 1 - overflow / 0.7) : 0;
      node.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      node.style.opacity = fade.toFixed(2);
      node.style.zIndex = String(100 + Math.round((n - rel) * 100));
      node.style.pointerEvents = fade > 0.2 ? 'auto' : 'none';
    } else {
      // Main diagonal stack along the steel hanging rail (zero blur, full opacity)
      const tx = rel * stepX;
      const ty = rel * stepY;
      const scale = Math.pow(0.91, rel);
      node.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      node.style.opacity = '1';
      node.style.zIndex = String(100 + Math.round((n - rel) * 100));
      node.style.pointerEvents = 'auto';
    }

    node.classList.toggle('is-active', isActive);
  });
}

let rackFontFitHooked = false;

function fitRackTitleToContainer() {
  const titleEl = document.getElementById('rack-item-title');
  const panelEl = titleEl?.closest('.rack-spec-panel');
  if (!titleEl || !panelEl) return;

  if (document.fonts && typeof document.fonts.load === 'function') {
    if (!document.fonts.check('100px "Aguero Serif"')) {
      document.fonts
        .load('100px "Aguero Serif"')
        .then(() => requestAnimationFrame(() => fitRackTitleToContainer()))
        .catch(() => {});
    }
    if (!rackFontFitHooked && typeof document.fonts.addEventListener === 'function') {
      rackFontFitHooked = true;
      document.fonts.addEventListener('loadingdone', () => {
        requestAnimationFrame(() => fitRackTitleToContainer());
      });
    }
  }

  const cs = getComputedStyle(panelEl);
  const availW =
    panelEl.clientWidth -
    parseFloat(cs.paddingLeft || '0') -
    parseFloat(cs.paddingRight || '0');
  if (!availW || availW <= 0) return;

  titleEl.style.whiteSpace = 'nowrap';
  titleEl.style.width = 'max-content';
  titleEl.style.fontSize = '100px';
  const measuredAt100 = titleEl.getBoundingClientRect().width || titleEl.scrollWidth || 100;
  const isMobile = window.innerWidth <= 960;
  const maxPx = isMobile ? 168 : 180;
  const minPx = 42;
  let targetPx = Math.floor((availW * 0.96 * 100) / measuredAt100);
  targetPx = Math.max(minPx, Math.min(maxPx, targetPx));
  titleEl.style.fontSize = `${targetPx}px`;

  const renderedW = titleEl.getBoundingClientRect().width;
  if (renderedW > availW && targetPx > minPx) {
    const corrected = Math.max(minPx, Math.floor((targetPx * availW * 0.97) / renderedW));
    titleEl.style.fontSize = `${corrected}px`;
  }
  titleEl.style.width = '100%';
}

function updateRackSpecPanel(animateSpec = false) {
  const refs = getRackDomRefs();
  const rackProducts = getActiveRackProducts();
  if (!refs.wrap || !rackProducts.length) return;

  const total = rackProducts.length;
  state.rackIndex = ((state.rackIndex % total) + total) % total;
  const activeProduct = rackProducts[state.rackIndex];
  const specPanel = refs.wrap.querySelector('.rack-spec-panel');

  if (animateSpec && specPanel) {
    specPanel.classList.remove('spec-animate');
    void specPanel.offsetWidth;
    specPanel.classList.add('spec-animate');
  }

  const idxText = String(state.rackIndex + 1).padStart(2, '0');
  const totalText = String(total).padStart(2, '0');
  const counterText = `${idxText} / ${totalText}`;

  if (refs.progressCurrent) refs.progressCurrent.textContent = idxText;
  if (refs.progressTotal) refs.progressTotal.textContent = totalText;
  if (refs.progressThumb) {
    refs.progressThumb.style.height = `${100 / total}%`;
    refs.progressThumb.style.transform = `translateY(${state.rackIndex * 100}%)`;
  }

  document.getElementById('rack-item-index').textContent = idxText;
  document.getElementById('rack-item-category').textContent = activeProduct.category;
  document.getElementById('rack-item-title').textContent = activeProduct.name;
  fitRackTitleToContainer();
  document.getElementById('rack-item-desc').textContent = activeProduct.description || '';
  document.getElementById('rack-item-price').innerHTML = formatCurrencyHtml(activeProduct.price);
  document.getElementById('rack-item-cat-val').textContent = activeProduct.category;
  document.getElementById('rack-counter').textContent = counterText;

  const progressFill = document.getElementById('rack-progress-fill');
  if (progressFill) {
    progressFill.style.width = `${(((state.rackIndex + 1) / total) * 100).toFixed(1)}%`;
  }
}

function setRackIndex(newIndex, immediate = false) {
  const rackProducts = getActiveRackProducts();
  const n = rackProducts.length;
  if (n === 0) return;

  const wrappedTarget = ((newIndex % n) + n) % n;
  if (immediate) {
    state.rackTargetPos = wrappedTarget;
    state.rackCurrentPos = wrappedTarget;
    state.rackIndex = wrappedTarget;
    updateRackGeometry();
    updateRackSpecPanel(false);
    return;
  }

  const curWrapped = ((state.rackTargetPos % n) + n) % n;
  let delta = wrappedTarget - curWrapped;
  if (delta < -n / 2) delta += n;
  if (delta > n - 1) delta -= n;

  state.rackTargetPos += delta;
  state.rackIndex = wrappedTarget;
  startRackAnimation();
  updateRackSpecPanel(true);
}

function stepSuit(delta) {
  const rackProducts = getActiveRackProducts();
  const n = rackProducts.length;
  if (n === 0) return;
  state.rackTargetPos += delta;
  state.rackIndex = ((state.rackTargetPos % n) + n) % n;
  startRackAnimation();
  updateRackSpecPanel(true);
}

function renderEditorialRack({ animateSpec = false, resetPosition = false } = {}) {
  const refs = getRackDomRefs();
  const emptyBox = document.getElementById('empty-catalog-state');
  const resetFilterBtn = document.getElementById('empty-reset-filter-btn');
  if (!refs.wrap) return;

  const rackProducts = getActiveRackProducts();
  const hasFilter = state.activeCategory !== 'all' || state.searchQuery.trim() !== '';

  if (!state.settings.isOpen) {
    refs.wrap.classList.add('hidden');
    if (emptyBox) emptyBox.classList.add('hidden');
    return;
  }

  if (!rackProducts.length) {
    refs.wrap.classList.add('hidden');
    if (state.rackRafId !== null) {
      cancelAnimationFrame(state.rackRafId);
      state.rackRafId = null;
    }
    if (emptyBox) emptyBox.classList.toggle('hidden', state.isLoadingCatalog);
    if (resetFilterBtn) resetFilterBtn.classList.toggle('hidden', !hasFilter);
    return;
  }

  if (emptyBox) emptyBox.classList.add('hidden');
  refs.wrap.classList.remove('hidden');

  const n = rackProducts.length;
  if (resetPosition) {
    if (state.rackRafId !== null) {
      cancelAnimationFrame(state.rackRafId);
      state.rackRafId = null;
    }
    state.rackIndex = 0;
    state.rackCurrentPos = 0;
    state.rackTargetPos = 0;
  } else {
    state.rackIndex = ((state.rackIndex % n) + n) % n;
    if (Math.abs(state.rackCurrentPos - state.rackTargetPos) < 0.01) {
      state.rackCurrentPos = state.rackIndex;
      state.rackTargetPos = state.rackIndex;
    }
  }

  buildRackDOM();
  updateRackSpecPanel(animateSpec);
  requestAnimationFrame(() => updateRackGeometry());
}

// ==================== CATEGORY NAVIGATION & FILTERING ====================
function getFilteredProducts() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.products.filter((p) => {
    const matchCat = state.activeCategory === 'all' || p.category === state.activeCategory;
    if (!matchCat) return false;
    if (!q) return true;
    const haystack = `${p.name} ${p.category} ${p.description}`.toLowerCase();
    return haystack.includes(q);
  });
}

function renderCategoryPills() {
  const container = document.getElementById('category-pills');
  if (!container) return;
  container.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `cat-pill-btn ${state.activeCategory === 'all' ? 'active' : ''}`;
  allBtn.textContent = 'الكل';
  allBtn.addEventListener('click', () => {
    state.activeCategory = 'all';
    renderCategoryPills();
    renderEditorialRack({ animateSpec: true, resetPosition: true });
  });
  container.appendChild(allBtn);

  for (const cat of state.categories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-pill-btn ${state.activeCategory === cat ? 'active' : ''}`;
    btn.textContent = cat;
    btn.addEventListener('click', () => {
      state.activeCategory = cat;
      renderCategoryPills();
      renderEditorialRack({ animateSpec: true, resetPosition: true });
    });
    container.appendChild(btn);
  }
}



// ==================== PRODUCT DETAIL MODAL & HISTORY ====================
function openProductModal(product, { pushHistory = true } = {}) {
  state.pdp.product = product;
  state.pdp.imageIdx = 0;
  state.pdp.qty = 1;

  if (pushHistory) {
    const targetPath = `/${encodeURIComponent(product.slug)}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ slug: product.slug }, '', targetPath);
    }
  }

  renderPdpModal();
  document.getElementById('pdp-modal').classList.remove('hidden');
}

function closeProductModal({ updateHistory = true } = {}) {
  document.getElementById('pdp-modal').classList.add('hidden');
  state.pdp.product = null;
  if (updateHistory && window.location.pathname !== '/') {
    window.history.pushState({}, '', '/');
  }
}

function renderPdpModal() {
  const p = state.pdp.product;
  if (!p) return;
  const images = p.images && p.images.length > 0 ? p.images : [NOAH_LOGO_URL];
  const idx = Math.min(state.pdp.imageIdx, images.length - 1);

  document.getElementById('pdp-category-tag').textContent = `${p.category} · /${p.slug}`;
  document.getElementById('pdp-title').textContent = p.name;
  document.getElementById('pdp-unit-price').innerHTML = formatCurrencyHtml(p.price);
  document.getElementById('pdp-description').textContent = p.description || '';
  document.getElementById('pdp-qty-val').textContent = String(state.pdp.qty);
  document.getElementById('pdp-line-total').innerHTML = formatCurrencyHtml(p.price * state.pdp.qty);

  const mainImg = document.getElementById('pdp-main-img');
  mainImg.src = safeUrl(images[idx]) || NOAH_LOGO_URL;
  mainImg.alt = p.name;
  mainImg.onerror = () => {
    mainImg.src = NOAH_LOGO_URL;
  };

  const thumbStrip = document.getElementById('pdp-thumb-strip');
  thumbStrip.innerHTML = '';
  images.forEach((src, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pdp-thumb-btn ${i === idx ? 'active' : ''}`;
    const img = document.createElement('img');
    img.src = safeUrl(src) || NOAH_LOGO_URL;
    img.alt = `${p.name} ${i + 1}`;
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => {
      img.src = NOAH_LOGO_URL;
    };
    btn.appendChild(img);
    btn.addEventListener('click', () => {
      state.pdp.imageIdx = i;
      renderPdpModal();
    });
    thumbStrip.appendChild(btn);
  });

  const shareUrl = `${window.location.origin}/${encodeURIComponent(p.slug)}`;
  document.getElementById('pdp-share-url').value = shareUrl;
}

function syncPdpFromPathOnLoad() {
  const pathSlug = decodeURIComponent(window.location.pathname.replace(/^\/+|\/+$/g, ''));
  if (!pathSlug || pathSlug === 'chef') return;
  const found = state.products.find(
    (p) => p.slug.toLowerCase() === pathSlug.toLowerCase()
  );
  if (found) {
    openProductModal(found, { pushHistory: false });
  }
}

// ==================== CART & CHECKOUT DRAWER ====================
function updateHeaderCartBadge() {
  const badge = document.getElementById('header-cart-badge');
  const count = state.cart.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  if (badge) badge.textContent = String(count);
}

function addToCart(product, quantity = 1) {
  const existing = state.cart.find((item) => item.productId === product.id);
  if (existing) {
    existing.quantity = Math.min(99, existing.quantity + quantity);
  } else {
    state.cart.push({
      productId: product.id,
      slug: product.slug,
      name: product.name,
      category: product.category,
      description: product.description || '',
      unitPrice: Number(product.price) || 0,
      primaryImage: product.primaryImage || '',
      quantity,
    });
  }
  saveCart();
}

function openCartDrawer(step = 'cart') {
  state.drawerStep = step;
  renderDrawer();
  document.getElementById('cart-drawer').classList.remove('hidden');
}

function closeCartDrawer() {
  document.getElementById('cart-drawer').classList.add('hidden');
}

function getCartSubtotal() {
  return state.cart.reduce(
    (sum, item) => sum + (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0),
    0
  );
}

function renderDrawer() {
  const titleEl = document.getElementById('drawer-title');
  const bodyEl = document.getElementById('drawer-body');
  const footerEl = document.getElementById('drawer-footer');

  if (state.drawerStep === 'cart') {
    titleEl.textContent = 'سلة التسوق';
    renderCartStep(bodyEl, footerEl);
  } else if (state.drawerStep === 'checkout') {
    titleEl.textContent = 'إتمام الطلب والدفع';
    renderCheckoutStep(bodyEl, footerEl);
  } else {
    titleEl.textContent = 'تم تأكيد طلبك بنجاح';
    renderSuccessStep(bodyEl, footerEl);
  }
}

function renderCartStep(bodyEl, footerEl) {
  bodyEl.innerHTML = '';
  footerEl.innerHTML = '';

  if (state.cart.length === 0) {
    bodyEl.innerHTML = `
      <div style="text-align: center; padding: 48px 16px; color: var(--ink-muted);">
        <p style="font-size: 1.1rem; margin-bottom: 16px;">سلة التسوق فارغة حالياً</p>
        <button id="empty-cart-browse" type="button" class="btn-editorial-primary">تصفح البدل</button>
      </div>
    `;
    document.getElementById('empty-cart-browse')?.addEventListener('click', closeCartDrawer);
    return;
  }

  const clearRow = document.createElement('div');
  clearRow.style.display = 'flex';
  clearRow.style.justifyContent = 'space-between';
  clearRow.style.alignItems = 'center';
  clearRow.innerHTML = `
    <span style="font-weight: 700;">المنتجات المختارة (${state.cart.length})</span>
    <button id="clear-cart-btn" type="button" style="background: transparent; border: 0; color: #b91c1c; font-weight: 700;">إفراغ السلة</button>
  `;
  bodyEl.appendChild(clearRow);
  clearRow.querySelector('#clear-cart-btn').addEventListener('click', () => {
    state.cart = [];
    saveCart();
    renderDrawer();
  });

  state.cart.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'cart-item-row';
    const imgSrc = safeUrl(item.primaryImage) || NOAH_LOGO_URL;
    row.innerHTML = `
      <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.name)}" class="cart-item-thumb" referrerpolicy="no-referrer" />
      <div style="display: flex; flex-direction: column; gap: 6px;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
          <div>
            <strong class="product-font" style="font-size: 1.15rem;">${escapeHtml(item.name)}</strong>
            <div style="font-size: 0.82rem; color: var(--ink-muted);">${escapeHtml(item.category)}</div>
          </div>
          <button class="cart-del-btn" type="button" style="border: 0; background: transparent; color: #b91c1c; font-weight: 700;">حذف</button>
        </div>
        <div style="font-size: 0.85rem; color: var(--ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 300px;">
          ${escapeHtml(item.description)}
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 4px;">
          <div class="qty-stepper" style="height: 32px;">
            <button class="cart-dec-btn" type="button" style="width: 30px; height: 30px;">−</button>
            <span class="tabular" style="min-width: 32px;">${item.quantity}</span>
            <button class="cart-inc-btn" type="button" style="width: 30px; height: 30px;">+</button>
          </div>
          <strong class="price-font tabular" style="font-size: 1.2rem;">${formatCurrencyHtml(item.unitPrice * item.quantity)}</strong>
        </div>
      </div>
    `;
    const thumb = row.querySelector('img');
    thumb.onerror = () => {
      thumb.src = NOAH_LOGO_URL;
    };
    row.querySelector('.cart-del-btn').addEventListener('click', () => {
      state.cart.splice(idx, 1);
      saveCart();
      renderDrawer();
    });
    row.querySelector('.cart-dec-btn').addEventListener('click', () => {
      if (item.quantity > 1) {
        item.quantity -= 1;
      } else {
        state.cart.splice(idx, 1);
      }
      saveCart();
      renderDrawer();
    });
    row.querySelector('.cart-inc-btn').addEventListener('click', () => {
      item.quantity = Math.min(99, item.quantity + 1);
      saveCart();
      renderDrawer();
    });
    bodyEl.appendChild(row);
  });

  const subtotal = getCartSubtotal();
  const deliveryFee = Number(state.settings.homeDeliveryFee) || 0;
  const grandTotal = subtotal + deliveryFee;

  footerEl.innerHTML = `
    <div class="invoice-summary-box" style="margin-bottom: 12px;">
      <div class="invoice-line"><span>المجموع الفرعي</span><strong class="price-font tabular">${formatCurrencyHtml(subtotal)}</strong></div>
      <div class="invoice-line"><span>رسوم التوصيل للمنزل</span><strong class="price-font tabular">${formatCurrencyHtml(deliveryFee)}</strong></div>
      <div class="invoice-line grand"><span>الإجمالي الكلي</span><strong class="price-font tabular" style="font-size: 1.35rem;">${formatCurrencyHtml(grandTotal)}</strong></div>
    </div>
    <button id="go-checkout-btn" type="button" class="btn-editorial-primary" style="width: 100%; padding: 12px;" ${
      !state.settings.isOpen ? 'disabled' : ''
    }>
      ${state.settings.isOpen ? 'المتابعة لإتمام الطلب' : 'المتجر مغلق حالياً'}
    </button>
  `;

  footerEl.querySelector('#go-checkout-btn')?.addEventListener('click', () => {
    if (!state.settings.isOpen) {
      showToast('المتجر مغلق حالياً، لا يمكن إتمام الطلب.');
      return;
    }
    state.drawerStep = 'checkout';
    renderDrawer();
  });
}

function renderCheckoutStep(bodyEl, footerEl) {
  const subtotal = getCartSubtotal();
  const deliveryFee = Number(state.settings.homeDeliveryFee) || 0;
  const grandTotal = subtotal + deliveryFee;
  const transferPhone = state.settings.transferPhone || DEFAULT_TRANSFER_PHONE;
  const isElectronic = state.checkoutForm.paymentMethod !== 'cod';

  bodyEl.innerHTML = `
    <button id="back-to-cart-btn" type="button" class="btn-editorial-secondary" style="align-self: flex-start;">
      → العودة إلى السلة
    </button>

    <form id="checkout-form" style="display: flex; flex-direction: column; gap: 14px;">
      <div class="form-field">
        <label class="form-label" for="co-name">الاسم الكامل *</label>
        <input id="co-name" class="editorial-input" type="text" required value="${escapeHtml(state.checkoutForm.customerName)}" placeholder="مثال: أحمد محمد محمود" />
      </div>
      <div class="form-field">
        <label class="form-label" for="co-phone">رقم الهاتف *</label>
        <input id="co-phone" class="editorial-input" type="tel" required value="${escapeHtml(state.checkoutForm.customerPhone)}" placeholder="01xxxxxxxxx" />
      </div>
      <div class="form-field">
        <label class="form-label" for="co-address">عنوان التوصيل بالتفصيل *</label>
        <textarea id="co-address" class="editorial-textarea" rows="2" required placeholder="المحافظة، المدينة، الشارع، رقم العقار والدور">${escapeHtml(state.checkoutForm.deliveryAddress)}</textarea>
      </div>
      <div class="form-field">
        <label class="form-label" for="co-notes">ملاحظات التوصيل (اختياري)</label>
        <input id="co-notes" class="editorial-input" type="text" value="${escapeHtml(state.checkoutForm.notes)}" placeholder="مثال: الاتصال قبل الوصول بنصف ساعة" />
      </div>

      <div class="form-field">
        <span class="form-label">اختر وسيلة الدفع *</span>
        <div class="payment-methods-grid">
          ${PAYMENT_OPTIONS.map(
            (opt) => `
            <button
              type="button"
              class="payment-option-card ${opt.id === 'cod' ? 'cod-full' : ''} ${
                state.checkoutForm.paymentMethod === opt.id ? 'active' : ''
              }"
              data-method="${opt.id}"
            >
              ${opt.svg}
              <span style="font-weight: 700; font-size: 0.92rem;">${escapeHtml(opt.label)}</span>
            </button>
          `
          ).join('')}
        </div>
      </div>

      ${
        isElectronic
          ? `
        <div class="electronic-transfer-box">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
            <div>
              <div style="font-size: 0.85rem; color: var(--ink-muted);">رقم التحويل الموحد</div>
              <strong class="tabular" style="font-size: 1.2rem; direction: ltr; display: inline-block;">${escapeHtml(transferPhone)}</strong>
            </div>
            <button id="copy-transfer-btn" type="button" class="btn-editorial-secondary" style="padding: 6px 12px;">نسخ الرقم</button>
          </div>
          <div style="padding: 10px 12px; background: #fff; border: 1px solid var(--border-stone); display: flex; justify-content: space-between;">
            <span>المبلغ المطلوب تحويله:</span>
            <strong class="tabular">${formatCurrency(grandTotal)}</strong>
          </div>
          <div class="form-field">
            <label class="form-label" for="co-wallet">رقم المحفظة / الحساب المحوّل منه *</label>
            <input id="co-wallet" class="editorial-input" type="tel" required value="${escapeHtml(state.checkoutForm.senderWalletPhone)}" placeholder="الرقم الذي تم التحويل منه" />
          </div>
          <div class="form-field">
            <label class="form-label" for="co-receipt">صورة إيصال التحويل (حد أقصى 8 ميجابايت) *</label>
            <input id="co-receipt" class="editorial-input" type="file" accept="image/*" />
            ${
              state.checkoutForm.receiptImage
                ? `
              <div style="margin-top: 8px; display: flex; flex-direction: column; gap: 8px;">
                <img src="${escapeHtml(state.checkoutForm.receiptImage)}" alt="معاينة الإيصال" class="receipt-preview-img" />
                <button id="remove-receipt-btn" type="button" class="btn-editorial-secondary" style="color: #b91c1c; border-color: #b91c1c;">إزالة صورة الإيصال</button>
              </div>
            `
                : ''
            }
          </div>
        </div>
      `
          : `
        <div class="electronic-transfer-box">
          <strong>تأكيد الدفع عند الاستلام (كاش)</strong>
          <div style="font-size: 0.94rem; color: var(--ink-muted);">
            سيتم دفع المبلغ الإجمالي شاملاً التوصيل وقدره <strong class="tabular" style="color: var(--ink-dark);">${formatCurrency(grandTotal)}</strong> لمندوب التوصيل عند الاستلام.
          </div>
        </div>
      `
      }
    </form>
  `;

  footerEl.innerHTML = `
    <div class="invoice-summary-box" style="margin-bottom: 12px;">
      <div class="invoice-line"><span>المجموع الفرعي</span><strong class="tabular">${formatCurrency(subtotal)}</strong></div>
      <div class="invoice-line"><span>رسوم التوصيل للمنزل</span><strong class="tabular">${formatCurrency(deliveryFee)}</strong></div>
      <div class="invoice-line grand"><span>الإجمالي المطلوب</span><strong class="tabular">${formatCurrency(grandTotal)}</strong></div>
    </div>
    <button id="submit-order-btn" type="button" class="btn-editorial-primary" style="width: 100%; padding: 12px;" ${
      state.isSubmittingOrder || !state.settings.isOpen ? 'disabled' : ''
    }>
      ${state.isSubmittingOrder ? 'جاري إرسال الطلب...' : 'تأكيد وإرسال الطلب'}
    </button>
  `;

  bodyEl.querySelector('#back-to-cart-btn').addEventListener('click', () => {
    state.drawerStep = 'cart';
    renderDrawer();
  });

  // Persist form inputs on change
  bodyEl.querySelector('#co-name').addEventListener('input', (e) => {
    state.checkoutForm.customerName = e.target.value;
  });
  bodyEl.querySelector('#co-phone').addEventListener('input', (e) => {
    state.checkoutForm.customerPhone = e.target.value;
  });
  bodyEl.querySelector('#co-address').addEventListener('input', (e) => {
    state.checkoutForm.deliveryAddress = e.target.value;
  });
  bodyEl.querySelector('#co-notes').addEventListener('input', (e) => {
    state.checkoutForm.notes = e.target.value;
  });
  bodyEl.querySelector('#co-wallet')?.addEventListener('input', (e) => {
    state.checkoutForm.senderWalletPhone = e.target.value;
  });

  bodyEl.querySelectorAll('.payment-option-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.checkoutForm.paymentMethod = btn.dataset.method;
      renderDrawer();
    });
  });

  bodyEl.querySelector('#copy-transfer-btn')?.addEventListener('click', async (e) => {
    const ok = await copyText(transferPhone);
    if (ok) {
      e.target.textContent = 'تم النسخ ✓';
      setTimeout(() => {
        e.target.textContent = 'نسخ الرقم';
      }, 1500);
    }
  });

  bodyEl.querySelector('#co-receipt')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('يرجى اختيار ملف صورة صالح فقط.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_RECEIPT_BYTES) {
      showToast('حجم الصورة يجب ألا يتجاوز 8 ميجابايت.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      state.checkoutForm.receiptImage = String(reader.result || '');
      renderDrawer();
    };
    reader.readAsDataURL(file);
  });

  bodyEl.querySelector('#remove-receipt-btn')?.addEventListener('click', () => {
    state.checkoutForm.receiptImage = '';
    renderDrawer();
  });

  footerEl.querySelector('#submit-order-btn').addEventListener('click', submitOrder);
}

async function submitOrder() {
  if (state.isSubmittingOrder) return;
  if (!state.settings.isOpen) {
    showToast('عذراً، المتجر مغلق حالياً.');
    return;
  }

  const f = state.checkoutForm;
  if (!f.customerName.trim() || !f.customerPhone.trim() || !f.deliveryAddress.trim()) {
    showToast('يرجى استكمال الاسم والهاتف وعنوان التوصيل.');
    return;
  }
  if (f.paymentMethod !== 'cod') {
    if (!f.senderWalletPhone.trim()) {
      showToast('يرجى إدخال رقم المحفظة المحول منه.');
      return;
    }
    if (!f.receiptImage) {
      showToast('يرجى إرفاق صورة إيصال التحويل.');
      return;
    }
  }

  state.isSubmittingOrder = true;
  renderDrawer();

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: f.customerName.trim(),
        customerPhone: f.customerPhone.trim(),
        deliveryAddress: f.deliveryAddress.trim(),
        notes: f.notes.trim(),
        paymentMethod: f.paymentMethod,
        senderWalletPhone: f.senderWalletPhone.trim(),
        receiptImage: f.receiptImage,
        items: state.cart.map((item) => ({
          productId: item.productId,
          slug: item.slug,
          quantity: item.quantity,
        })),
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'تعذر إرسال الطلب.');
      state.isSubmittingOrder = false;
      renderDrawer();
      return;
    }

    state.lastCreatedOrder = data.order;
    addRecentOrderCode(data.order.orderCode);
    state.cart = [];
    saveCart();
    state.checkoutForm.receiptImage = '';
    state.checkoutForm.notes = '';
    state.drawerStep = 'success';
    state.isSubmittingOrder = false;

    syncChannel?.postMessage({ type: 'ORDER_CREATED', orderCode: data.order.orderCode });
    await fetchOrders();
    renderDrawer();
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ في الاتصال أثناء إرسال الطلب.');
    state.isSubmittingOrder = false;
    renderDrawer();
  }
}

function renderSuccessStep(bodyEl, footerEl) {
  const ord = state.lastCreatedOrder;
  const csPhone = state.settings.customerServicePhone || DEFAULT_CS_PHONE;
  const waHref = buildWhatsappUrl(
    csPhone,
    `مرحباً دار نوح، أود متابعة طلبي رقم ${ord?.orderCode || ''}`
  );

  bodyEl.innerHTML = `
    <div style="padding: 22px; background: #fff; border: 1px solid var(--border-stone-strong); text-align: center; display: flex; flex-direction: column; gap: 12px;">
      <div style="font-size: 0.9rem; color: var(--ink-muted);">رقم الطلب المرجعي</div>
      <div class="en-serif tabular" style="font-size: 2.2rem; font-weight: 700;">${escapeHtml(ord?.orderCode || '')}</div>
      <div style="color: var(--status-finished); font-weight: 700;">تم استلام طلبك بنجاح وهو الآن قيد المراجعة</div>
    </div>

    <div class="invoice-summary-box">
      <div class="invoice-line"><span>طريقة الدفع</span><strong>${escapeHtml(ord?.paymentMethodLabel || '')}</strong></div>
      <div class="invoice-line"><span>عنوان التوصيل</span><strong>${escapeHtml(ord?.deliveryAddress || '')}</strong></div>
      <div class="invoice-line"><span>رسوم التوصيل</span><strong class="tabular">${formatCurrency(ord?.deliveryFee || 0)}</strong></div>
      <div class="invoice-line grand"><span>الإجمالي الكلي</span><strong class="tabular">${formatCurrency(ord?.total || 0)}</strong></div>
    </div>

    <div style="padding: 16px; background: #f5f3ed; border: 1px solid var(--border-stone); display: flex; flex-direction: column; gap: 10px;">
      <div style="font-weight: 700;">خدمة عملاء نوح: <span class="tabular" dir="ltr">${escapeHtml(csPhone)}</span></div>
      <div style="display: flex; gap: 10px; flex-wrap: wrap;">
        <button id="success-copy-cs" type="button" class="btn-editorial-secondary">نسخ رقم الخدمة</button>
        <a href="${escapeHtml(waHref)}" target="_blank" rel="noopener noreferrer" class="btn-editorial-secondary">تواصل واتساب</a>
      </div>
    </div>
  `;

  footerEl.innerHTML = `
    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
      <button id="success-track-btn" type="button" class="btn-editorial-primary">تتبع في طلباتي</button>
      <button id="success-continue-btn" type="button" class="btn-editorial-secondary">متابعة التسوق</button>
    </div>
  `;

  bodyEl.querySelector('#success-copy-cs').addEventListener('click', async (e) => {
    const ok = await copyText(csPhone);
    if (ok) {
      e.target.textContent = 'تم النسخ ✓';
      setTimeout(() => {
        e.target.textContent = 'نسخ رقم الخدمة';
      }, 1400);
    }
  });

  footerEl.querySelector('#success-track-btn').addEventListener('click', () => {
    closeCartDrawer();
    openOrdersModal();
  });

  footerEl.querySelector('#success-continue-btn').addEventListener('click', () => {
    closeCartDrawer();
  });
}

// ==================== MY ORDERS MODAL ====================
async function openOrdersModal() {
  document.getElementById('orders-modal').classList.remove('hidden');
  await fetchOrders();
  renderOrdersModalBody();
}

function closeOrdersModal() {
  document.getElementById('orders-modal').classList.add('hidden');
}

function renderOrdersModalBody() {
  const body = document.getElementById('orders-modal-body');
  if (!body) return;

  if (state.orders.length === 0) {
    body.innerHTML = `<div style="text-align: center; padding: 36px; color: var(--ink-muted);">لا توجد طلبات مسجلة حالياً.</div>`;
    return;
  }

  const recentSet = new Set(state.recentOrderCodes);
  body.innerHTML = state.orders
    .map((ord) => {
      const meta = STATUS_META[ord.status] || STATUS_META.pending;
      const isRecent = recentSet.has(ord.orderCode);
      return `
        <div class="order-track-card ${isRecent ? 'highlight-new' : ''}">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;">
            <div>
              <strong class="en-serif tabular" style="font-size: 1.25rem;">${escapeHtml(ord.orderCode)}</strong>
              ${isRecent ? '<span style="margin-inline-start: 8px; font-size: 0.82rem; font-weight: 700;">· طلب جديد</span>' : ''}
              <div style="font-size: 0.84rem; color: var(--ink-muted);">${escapeHtml(formatDateTime(ord.createdAt))}</div>
            </div>
            <span class="status-label ${meta.className}">${escapeHtml(meta.label)}</span>
          </div>

          ${
            ord.status === 'rejected' && ord.rejectionReason
              ? `<div class="rejection-reason-box"><strong>سبب الرفض:</strong> ${escapeHtml(ord.rejectionReason)}</div>`
              : ''
          }

          <div style="border-top: 1px solid var(--border-stone); border-bottom: 1px solid var(--border-stone); padding-block: 8px; display: flex; flex-direction: column; gap: 4px;">
            ${(ord.items || [])
              .map(
                (it) => `
              <div style="display: flex; justify-content: space-between; font-size: 0.94rem;">
                <span class="product-font" style="font-size: 1.08rem;">${escapeHtml(it.productName)} × ${it.quantity}</span>
                <strong class="price-font tabular" style="font-size: 1.1rem;">${formatCurrencyHtml(it.lineTotal)}</strong>
              </div>
            `
              )
              .join('')}
          </div>

          <div style="font-size: 0.9rem; color: var(--ink-muted); display: grid; gap: 4px;">
            <div><strong>الدفع:</strong> ${escapeHtml(ord.paymentMethodLabel)} ${
        ord.senderWalletPhone ? `(محفظة: ${escapeHtml(ord.senderWalletPhone)})` : ''
      }</div>
            <div><strong>العنوان:</strong> ${escapeHtml(ord.deliveryAddress)}</div>
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; padding-top: 6px; border-top: 1px solid var(--border-stone);">
            <span style="font-size: 0.9rem; color: var(--ink-muted);">التوصيل: <strong class="price-font tabular">${formatCurrencyHtml(ord.deliveryFee)}</strong></span>
            <strong class="price-font tabular" style="font-size: 1.35rem;">الإجمالي: ${formatCurrencyHtml(ord.total)}</strong>
          </div>
        </div>
      `;
    })
    .join('');
}

// ==================== EVENT WIRING & POLLING ====================
function wireEvents() {
  document.getElementById('brand-reset-btn').addEventListener('click', () => {
    state.activeCategory = 'all';
    state.searchQuery = '';
    document.getElementById('search-input').value = '';
    document.getElementById('clear-search-btn').classList.add('hidden');
    closeProductModal();
    closeCartDrawer();
    closeOrdersModal();
    renderCategoryPills();
    renderEditorialRack({ animateSpec: true, resetPosition: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const searchInput = document.getElementById('search-input');
  const clearSearchBtn = document.getElementById('clear-search-btn');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    clearSearchBtn.classList.toggle('hidden', !state.searchQuery);
    renderEditorialRack({ animateSpec: false, resetPosition: true });
  });
  clearSearchBtn.addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    renderEditorialRack({ animateSpec: false, resetPosition: true });
  });

  document.getElementById('refresh-catalog-btn')?.addEventListener('click', () => {
    fetchProducts({ fresh: true });
    showToast('جاري تحديث الكتالوج من جدول البيانات...');
  });
  document.getElementById('empty-reset-filter-btn')?.addEventListener('click', () => {
    state.activeCategory = 'all';
    state.searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    renderCategoryPills();
    renderEditorialRack({ animateSpec: true, resetPosition: true });
  });
  document.getElementById('empty-refresh-btn')?.addEventListener('click', () => {
    fetchProducts({ fresh: true });
  });

  // Rack controls: editorial arrows, stage swipe buttons, live pointer drag, wheel, keyboard
  document.getElementById('rack-prev-btn').addEventListener('click', () => {
    stepSuit(-1);
  });
  document.getElementById('rack-next-btn').addEventListener('click', () => {
    stepSuit(1);
  });
  const stagePrevBtn = document.getElementById('rack-stage-prev-btn');
  const stageSwipeBtn = document.getElementById('rack-stage-swipe-btn');
  const stageNextBtn = document.getElementById('rack-stage-next-btn');
  if (stagePrevBtn) {
    stagePrevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepSuit(-1);
    });
  }
  if (stageSwipeBtn) {
    stageSwipeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepSuit(1);
    });
  }
  if (stageNextBtn) {
    stageNextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepSuit(1);
    });
  }

  const rackStage = document.getElementById('rackStage');
  if (rackStage) {
    rackStage.addEventListener(
      'wheel',
      (e) => {
        if (!state.settings.isOpen) return;
        const dominantDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (Math.abs(dominantDelta) < 12) return;
        // Let vertical page scroll work normally unless horizontal wheel or shift-wheel is used, or cursor is dragging
        if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) && !e.shiftKey) return;
        e.preventDefault();
        if (state.rackWheelLocked) return;
        state.rackWheelLocked = true;
        stepSuit(dominantDelta > 0 ? 1 : -1);
        setTimeout(() => {
          state.rackWheelLocked = false;
        }, 320);
      },
      { passive: false }
    );

    rackStage.addEventListener('pointerdown', (e) => {
      if (!state.settings.isOpen || !getActiveRackProducts().length) return;
      if (e.target.closest('.rack-swipe-controls')) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      if (state.rackRafId !== null) {
        cancelAnimationFrame(state.rackRafId);
        state.rackRafId = null;
      }

      state.rackIsDragging = true;
      state.rackDragStartX = e.clientX;
      state.rackDragDeltaX = 0;
      state.rackDragStartPos = state.rackCurrentPos;
      rackStage.classList.add('is-dragging');

      if (rackStage.setPointerCapture) {
        try {
          rackStage.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors
        }
      }
    });

    rackStage.addEventListener('pointermove', (e) => {
      if (!state.rackIsDragging) return;
      state.rackDragDeltaX = e.clientX - state.rackDragStartX;
      const stageW = rackStage.clientWidth || 600;
      const dragSensitivity = Math.max(150, stageW * 0.34);
      const dragProgress = Math.max(-0.95, Math.min(0.95, -state.rackDragDeltaX / dragSensitivity));
      state.rackCurrentPos = state.rackDragStartPos + dragProgress;
      updateRackGeometry();
    });

    const finishPointerDrag = (e) => {
      if (!state.rackIsDragging) return;
      const dx = state.rackDragDeltaX;
      state.rackIsDragging = false;
      state.rackDragDeltaX = 0;
      rackStage.classList.remove('is-dragging');

      if (rackStage.releasePointerCapture && e && e.pointerId !== undefined) {
        try {
          rackStage.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore release errors
        }
      }

      if (Math.abs(dx) > 8) {
        state.rackJustDragged = true;
        setTimeout(() => {
          state.rackJustDragged = false;
        }, 90);
      }

      if (Math.abs(dx) > 36) {
        stepSuit(dx < 0 ? 1 : -1);
      } else {
        startRackAnimation();
      }
    };

    rackStage.addEventListener('pointerup', finishPointerDrag);
    rackStage.addEventListener('pointercancel', finishPointerDrag);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        updateRackGeometry();
      });
      ro.observe(rackStage);
    }
  }

  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!document.getElementById('pdp-modal')?.classList.contains('hidden')) return;
    if (!document.getElementById('cart-drawer')?.classList.contains('hidden')) return;
    if (!document.getElementById('orders-modal')?.classList.contains('hidden')) return;
    if (!state.settings.isOpen || !getActiveRackProducts().length) return;
    if (e.key === 'ArrowRight') {
      stepSuit(1);
    } else if (e.key === 'ArrowLeft') {
      stepSuit(-1);
    }
  });
  document.getElementById('rack-view-detail-btn').addEventListener('click', () => {
    const rackProducts = getActiveRackProducts();
    const prod = rackProducts[state.rackIndex];
    if (prod) openProductModal(prod);
  });
  document.getElementById('rack-buy-now-btn').addEventListener('click', () => {
    const rackProducts = getActiveRackProducts();
    const prod = rackProducts[state.rackIndex];
    if (prod) {
      addToCart(prod, 1);
      openCartDrawer('checkout');
    }
  });

  // Footer copy CS phone
  document.getElementById('footer-copy-cs-btn').addEventListener('click', async (e) => {
    const ok = await copyText(state.settings.customerServicePhone || DEFAULT_CS_PHONE);
    if (ok) {
      e.target.textContent = 'تم النسخ ✓';
      setTimeout(() => {
        e.target.textContent = 'نسخ الرقم';
      }, 1500);
    }
  });

  // PDP Modal controls
  document.getElementById('pdp-close-btn').addEventListener('click', () => closeProductModal());
  document.getElementById('pdp-modal').addEventListener('click', (e) => {
    if (e.target.id === 'pdp-modal') closeProductModal();
  });
  document.getElementById('pdp-prev-img').addEventListener('click', () => {
    const p = state.pdp.product;
    if (!p) return;
    const len = Math.max(1, p.images?.length || 1);
    state.pdp.imageIdx = (state.pdp.imageIdx - 1 + len) % len;
    renderPdpModal();
  });
  document.getElementById('pdp-next-img').addEventListener('click', () => {
    const p = state.pdp.product;
    if (!p) return;
    const len = Math.max(1, p.images?.length || 1);
    state.pdp.imageIdx = (state.pdp.imageIdx + 1) % len;
    renderPdpModal();
  });
  document.getElementById('pdp-qty-dec').addEventListener('click', () => {
    if (state.pdp.qty > 1) {
      state.pdp.qty -= 1;
      renderPdpModal();
    }
  });
  document.getElementById('pdp-qty-inc').addEventListener('click', () => {
    if (state.pdp.qty < 99) {
      state.pdp.qty += 1;
      renderPdpModal();
    }
  });
  document.getElementById('pdp-add-cart-btn').addEventListener('click', (e) => {
    if (!state.pdp.product) return;
    addToCart(state.pdp.product, state.pdp.qty);
    e.target.textContent = 'تمت الإضافة ✓';
    setTimeout(() => {
      e.target.textContent = 'أضف إلى السلة';
    }, 1300);
  });
  document.getElementById('pdp-buy-now-btn').addEventListener('click', () => {
    if (!state.pdp.product) return;
    addToCart(state.pdp.product, state.pdp.qty);
    closeProductModal();
    openCartDrawer('checkout');
  });
  document.getElementById('pdp-copy-url-btn').addEventListener('click', async (e) => {
    const val = document.getElementById('pdp-share-url').value;
    const ok = await copyText(val);
    if (ok) {
      e.target.textContent = 'تم النسخ ✓';
      setTimeout(() => {
        e.target.textContent = 'نسخ الرابط';
      }, 1500);
    }
  });

  // Cart Drawer
  document.getElementById('open-cart-btn').addEventListener('click', () => openCartDrawer('cart'));
  document.getElementById('drawer-close-btn').addEventListener('click', closeCartDrawer);
  document.getElementById('cart-drawer').addEventListener('click', (e) => {
    if (e.target.id === 'cart-drawer') closeCartDrawer();
  });

  // Orders Modal
  document.getElementById('my-orders-btn').addEventListener('click', openOrdersModal);
  document.getElementById('orders-close-btn').addEventListener('click', closeOrdersModal);
  document.getElementById('orders-modal').addEventListener('click', (e) => {
    if (e.target.id === 'orders-modal') closeOrdersModal();
  });

  // Browser back/forward for product URLs
  window.addEventListener('popstate', () => {
    const slug = decodeURIComponent(window.location.pathname.replace(/^\/+|\/+$/g, ''));
    if (!slug) {
      closeProductModal({ updateHistory: false });
      return;
    }
    const found = state.products.find((p) => p.slug.toLowerCase() === slug.toLowerCase());
    if (found) {
      openProductModal(found, { pushHistory: false });
    }
  });

  // Recompute rack SVG geometry and title fit on responsive viewport resize & font load
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => fitRackTitleToContainer());
  }
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      updateRackGeometry();
      fitRackTitleToContainer();
    }, 80);
  });

  // BroadcastChannel real-time sync
  if (syncChannel) {
    syncChannel.addEventListener('message', (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'SETTINGS_UPDATED') {
        fetchSettings();
      } else if (
        msg.type === 'ORDER_CREATED' ||
        msg.type === 'ORDER_UPDATED' ||
        msg.type === 'ORDER_DELETED'
      ) {
        fetchOrders();
      }
    });
  }
}

async function init() {
  updateHeaderCartBadge();
  wireEvents();
  await Promise.all([fetchSettings(), fetchProducts(), fetchOrders()]);

  // Poll /api/settings every 5 seconds & /api/orders every 4 seconds
  setInterval(fetchSettings, 5000);
  setInterval(fetchOrders, 4000);
}

init();
