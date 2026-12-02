import {
  NOAH_LOGO_URL,
  DEFAULT_CS_PHONE,
  STATUS_META,
  getPaymentOption,
  escapeHtml,
  safeUrl,
  formatCurrency,
  formatDateTime,
  createSyncChannel,
} from './shared.js';

const CHEF_TOKEN_KEY = 'noah_chef_session_token';
const SOUND_MUTED_KEY = 'noah_chef_sound_muted';

const state = {
  token: localStorage.getItem(CHEF_TOKEN_KEY) || '',
  needsSetup: false,
  authenticated: false,
  activeTab: 'active', // 'active' | 'archive' | 'analytics' | 'settings'
  activeFilter: 'all',
  analyticsPeriod: '30d',
  analyticsSubTab: 'orders', // 'orders' | 'products'
  orders: [],
  knownOrderIds: new Set(),
  initialOrdersLoaded: false,
  selectedArchiveIds: new Set(),
  analyticsData: null,
  settings: {
    isOpen: true,
    openTime: '10:00',
    closeTime: '23:00',
    customNote: '',
    homeDeliveryFee: 80,
  },
  settingsDirty: false,
  catalog: [],
  soundMuted: localStorage.getItem(SOUND_MUTED_KEY) === '1',
  audioCtx: null,
  pendingRejectOrderId: null,
  pendingDeleteAction: null,
};

const syncChannel = createSyncChannel();

// ==================== WEB AUDIO API CHIME ====================
function unlockAudio() {
  try {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) state.audioCtx = new AudioCtx();
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume();
    }
  } catch {
    // ignore
  }
}

function playNotificationChime() {
  if (state.soundMuted) return;
  try {
    unlockAudio();
    const ctx = state.audioCtx;
    if (!ctx) return;

    const now = ctx.currentTime;
    const tones = [880, 1174.66]; // Crisp two-tone A5 -> D6 chime
    tones.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.36);
    });
  } catch {
    // ignore audio errors
  }
}

function updateSoundButtonUI() {
  const btn = document.getElementById('sound-toggle-btn');
  if (!btn) return;
  btn.textContent = state.soundMuted ? 'تنبيهات الصوت: مكتومة' : 'تنبيهات الصوت: مفعّلة';
}

function showChefToast(message) {
  const stack = document.getElementById('chef-toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

// ==================== AUTHENTICATED FETCH ====================
async function chefFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (state.token) {
    headers.set('Authorization', `Bearer ${state.token}`);
  }
  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });
  if (res.status === 401 && state.authenticated) {
    handleForceLogout();
  }
  return res;
}

function handleForceLogout() {
  state.authenticated = false;
  state.token = '';
  localStorage.removeItem(CHEF_TOKEN_KEY);
  document.getElementById('chef-dashboard-shell').classList.add('hidden');
  document.getElementById('chef-auth-screen').classList.remove('hidden');
}

// ==================== AUTH BOOTSTRAP ====================
async function checkAuthStatus() {
  try {
    const res = await chefFetch('/api/chef/auth/status', { cache: 'no-store' });
    const data = await res.json();
    state.needsSetup = Boolean(data.needsSetup);
    state.authenticated = Boolean(data.authenticated);

    const setupBanner = document.getElementById('auth-setup-banner');
    const pinLabel = document.getElementById('chef-pin-label');
    const submitBtn = document.getElementById('chef-auth-submit');

    if (state.needsSetup) {
      setupBanner.classList.remove('hidden');
      pinLabel.textContent = 'تعيين رمز الإدارة الجديد (4 أحرف/أرقام على الأقل)';
      submitBtn.textContent = 'حفظ رمز الإدارة والدخول';
    } else {
      setupBanner.classList.add('hidden');
      pinLabel.textContent = 'رمز الدخول (PIN)';
      submitBtn.textContent = 'دخول إلى لوحة الإدارة';
    }

    if (state.authenticated) {
      enterDashboard();
    }
  } catch (err) {
    console.error('Auth status check failed:', err);
  }
}

async function enterDashboard() {
  document.getElementById('chef-auth-screen').classList.add('hidden');
  document.getElementById('chef-dashboard-shell').classList.remove('hidden');
  updateSoundButtonUI();
  await Promise.all([
    fetchChefOrders(),
    fetchChefSettings(),
    fetchChefCatalog(),
    fetchAnalytics(),
  ]);
  renderCurrentTab();
}

// ==================== DATA LOADERS ====================
async function fetchChefOrders() {
  if (!state.authenticated) return;
  try {
    const res = await chefFetch('/api/chef/orders', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const list = Array.isArray(data.orders) ? data.orders : [];

    if (state.initialOrdersLoaded) {
      const newlyArrived = list.filter((o) => !state.knownOrderIds.has(o.id));
      if (newlyArrived.length > 0) {
        playNotificationChime();
        newlyArrived.forEach((o) => {
          showChefToast(`وصل طلب جديد: ${o.orderCode} — ${o.customerName}`);
        });
      }
    }

    state.orders = list;
    state.knownOrderIds = new Set(list.map((o) => o.id));
    state.initialOrdersLoaded = true;

    if (state.activeTab === 'active' || state.activeTab === 'archive') {
      renderCurrentTab();
    }
  } catch (err) {
    console.warn('Chef orders poll error:', err);
  }
}

async function fetchChefSettings() {
  if (!state.authenticated) return;
  try {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!state.settingsDirty) {
      state.settings = {
        isOpen: Boolean(data.isOpen),
        openTime: data.openTime || '10:00',
        closeTime: data.closeTime || '23:00',
        customNote: data.customNote || '',
        homeDeliveryFee: Number(data.homeDeliveryFee) || 0,
      };
      if (state.activeTab === 'settings') {
        renderSettingsTab();
      }
    }
  } catch (err) {
    console.warn('Settings poll error:', err);
  }
}

async function fetchChefCatalog({ fresh = false } = {}) {
  if (!state.authenticated) return;
  try {
    const url = fresh ? '/api/chef/catalog?fresh=1' : '/api/chef/catalog';
    const res = await chefFetch(url, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    state.catalog = Array.isArray(data.products) ? data.products : [];
    if (state.activeTab === 'settings') {
      renderSettingsTab();
    }
  } catch (err) {
    console.warn('Chef catalog error:', err);
  }
}

async function fetchAnalytics() {
  if (!state.authenticated) return;
  try {
    const res = await chefFetch(
      `/api/chef/analytics?period=${encodeURIComponent(state.analyticsPeriod)}`,
      { cache: 'no-store' }
    );
    if (!res.ok) return;
    state.analyticsData = await res.json();
    if (state.activeTab === 'analytics') {
      renderAnalyticsTab();
    }
  } catch (err) {
    console.warn('Analytics error:', err);
  }
}

// ==================== TAB ROUTING ====================
function renderCurrentTab() {
  document.querySelectorAll('.chef-tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
  });
  document.getElementById('tab-active').classList.toggle('hidden', state.activeTab !== 'active');
  document.getElementById('tab-archive').classList.toggle('hidden', state.activeTab !== 'archive');
  document.getElementById('tab-analytics').classList.toggle('hidden', state.activeTab !== 'analytics');
  document.getElementById('tab-settings').classList.toggle('hidden', state.activeTab !== 'settings');

  if (state.activeTab === 'active') renderActiveOrdersTab();
  else if (state.activeTab === 'archive') renderArchiveTab();
  else if (state.activeTab === 'analytics') renderAnalyticsTab();
  else renderSettingsTab();
}

// ==================== TAB 1: ACTIVE ORDERS ====================
function renderActiveOrdersTab() {
  const container = document.getElementById('tab-active');
  const activeOrders = state.orders.filter((o) => !o.isArchived);

  const counts = {
    all: activeOrders.length,
    pending: activeOrders.filter((o) => o.status === 'pending').length,
    in_progress: activeOrders.filter((o) => o.status === 'in_progress').length,
    finished: activeOrders.filter((o) => o.status === 'finished').length,
    rejected: activeOrders.filter((o) => o.status === 'rejected').length,
  };

  const filtered =
    state.activeFilter === 'all'
      ? activeOrders
      : activeOrders.filter((o) => o.status === state.activeFilter);

  const filterDefs = [
    { id: 'all', label: 'الكل' },
    { id: 'pending', label: 'قيد الانتظار' },
    { id: 'in_progress', label: 'قيد التجهيز' },
    { id: 'finished', label: 'مكتمل' },
    { id: 'rejected', label: 'مرفوض' },
  ];

  container.innerHTML = `
    <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px;">
      <h2 style="margin: 0;">[ الطلبات النشطة ]</h2>
      <div class="chef-filters-row" style="margin-bottom: 0;">
        ${filterDefs
          .map(
            (f) => `
          <button type="button" class="cat-pill-btn ${state.activeFilter === f.id ? 'active' : ''}" data-filter="${f.id}">
            ${f.label} (<span class="tabular">${counts[f.id]}</span>)
          </button>
        `
          )
          .join('')}
      </div>
    </div>

    ${
      filtered.length === 0
        ? `<div class="empty-catalog-box">لا توجد طلبات في هذا التصنيف حالياً.</div>`
        : `<div class="chef-orders-grid" id="active-orders-grid"></div>`
    }
  `;

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeFilter = btn.dataset.filter;
      renderActiveOrdersTab();
    });
  });

  const grid = container.querySelector('#active-orders-grid');
  if (!grid) return;

  for (const ord of filtered) {
    const meta = STATUS_META[ord.status] || STATUS_META.pending;
    const payOpt = getPaymentOption(ord.paymentMethod);
    const card = document.createElement('article');
    card.className = 'chef-order-card';

    const receiptBadge =
      ord.paymentMethod === 'cod'
        ? `<span class="status-label" style="color: #141414; background: #e7e5dd;">دفع عند الاستلام (COD)</span>`
        : ord.receiptImage
        ? `<button type="button" class="btn-editorial-secondary inspect-receipt-btn" style="padding: 5px 12px;">فحص الإيصال</button>`
        : `<span class="status-label status-rejected">إيصال مفقود</span>`;

    card.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
        <div>
          <strong class="en-serif tabular" style="font-size: 1.35rem;">${escapeHtml(ord.orderCode)}</strong>
          <div style="font-size: 0.84rem; color: var(--ink-muted);">${escapeHtml(formatDateTime(ord.createdAt))}</div>
        </div>
        <span class="status-label ${meta.className}">${escapeHtml(meta.label)}</span>
      </div>

      <div style="display: grid; gap: 4px; font-size: 0.94rem;">
        <div><strong>العميل:</strong> ${escapeHtml(ord.customerName)}</div>
        <div><strong>الهاتف:</strong> <a href="tel:${escapeHtml(ord.customerPhone)}" class="tabular" style="text-decoration: underline;" dir="ltr">${escapeHtml(ord.customerPhone)}</a></div>
        <div><strong>العنوان:</strong> ${escapeHtml(ord.deliveryAddress)}</div>
        ${ord.notes ? `<div><strong>ملاحظات:</strong> ${escapeHtml(ord.notes)}</div>` : ''}
      </div>

      ${
        ord.status === 'rejected' && ord.rejectionReason
          ? `<div class="rejection-reason-box"><strong>سبب الرفض:</strong> ${escapeHtml(ord.rejectionReason)}</div>`
          : ''
      }

      <div style="padding: 10px; background: #fff; border: 1px solid var(--border-stone); display: flex; flex-direction: column; gap: 6px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            ${payOpt.svg}
            <strong>${escapeHtml(ord.paymentMethodLabel)}</strong>
          </div>
          ${receiptBadge}
        </div>
        ${
          ord.senderWalletPhone
            ? `<div style="font-size: 0.88rem; color: var(--ink-muted);">رقم المحفظة: <strong class="tabular" dir="ltr">${escapeHtml(ord.senderWalletPhone)}</strong></div>`
            : ''
        }
      </div>

      <div style="border-top: 1px solid var(--border-stone); border-bottom: 1px solid var(--border-stone); padding-block: 8px; display: flex; flex-direction: column; gap: 4px;">
        ${(ord.items || [])
          .map(
            (it) => `
          <div style="display: flex; justify-content: space-between; font-size: 0.92rem;">
            <span>${escapeHtml(it.productName)} × ${it.quantity}</span>
            <strong class="tabular">${formatCurrency(it.lineTotal)}</strong>
          </div>
        `
          )
          .join('')}
      </div>

      <div style="display: flex; justify-content: space-between; align-items: center;">
        <span style="color: var(--ink-muted); font-size: 0.9rem;">التوصيل: <strong class="tabular">${formatCurrency(ord.deliveryFee)}</strong></span>
        <strong class="tabular" style="font-size: 1.2rem;">الإجمالي: ${formatCurrency(ord.total)}</strong>
      </div>

      <div style="display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px;">
        ${
          ord.status === 'pending'
            ? `
          <button type="button" class="btn-editorial-primary act-progress-btn">بدء التجهيز</button>
          <button type="button" class="btn-editorial-secondary act-reject-btn" style="color: #b91c1c; border-color: #b91c1c;">رفض الطلب</button>
        `
            : ''
        }
        ${
          ord.status === 'in_progress'
            ? `
          <button type="button" class="btn-editorial-primary act-finish-btn" style="background: #15803d; border-color: #15803d;">تأكيد التسليم والانتهاء</button>
          <button type="button" class="btn-editorial-secondary act-reject-btn" style="color: #b91c1c; border-color: #b91c1c;">رفض الطلب</button>
        `
            : ''
        }
        ${
          ord.status === 'finished' || ord.status === 'rejected'
            ? `<button type="button" class="btn-editorial-secondary act-archive-btn">أرشفة الطلب</button>`
            : ''
        }
        <button type="button" class="btn-editorial-secondary act-print-btn">طباعة الفاتورة</button>
      </div>
    `;

    card.querySelector('.inspect-receipt-btn')?.addEventListener('click', () => openReceiptModal(ord));
    card.querySelector('.act-progress-btn')?.addEventListener('click', () =>
      patchOrder(ord.id, { status: 'in_progress' })
    );
    card.querySelector('.act-finish-btn')?.addEventListener('click', () =>
      patchOrder(ord.id, { status: 'finished' })
    );
    card.querySelector('.act-reject-btn')?.addEventListener('click', () => openRejectModal(ord));
    card.querySelector('.act-archive-btn')?.addEventListener('click', () =>
      patchOrder(ord.id, { isArchived: true })
    );
    card.querySelector('.act-print-btn')?.addEventListener('click', () => printThermalReceipt(ord));

    grid.appendChild(card);
  }
}

async function patchOrder(orderId, payload) {
  try {
    const res = await chefFetch(`/api/chef/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      showChefToast(data.error || 'تعذر تحديث الطلب.');
      return;
    }
    syncChannel?.postMessage({ type: 'ORDER_UPDATED', orderId });
    await Promise.all([fetchChefOrders(), fetchAnalytics()]);
    renderCurrentTab();
  } catch (err) {
    console.error(err);
    showChefToast('حدث خطأ أثناء تحديث الطلب.');
  }
}

// ==================== RECEIPT MODAL & REJECTION MODAL ====================
function openReceiptModal(ord) {
  const modal = document.getElementById('receipt-modal');
  const title = document.getElementById('receipt-modal-title');
  const body = document.getElementById('receipt-modal-body');

  title.textContent = `إيصال التحويل — ${ord.orderCode}`;
  const imgSrc = safeUrl(ord.receiptImage);

  body.innerHTML = `
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; padding: 14px; background: #fff; border: 1px solid var(--border-stone);">
      <div><span style="color: var(--ink-muted);">الوسيلة:</span> <strong>${escapeHtml(ord.paymentMethodLabel)}</strong></div>
      <div><span style="color: var(--ink-muted);">محفظة العميل:</span> <strong class="tabular" dir="ltr">${escapeHtml(ord.senderWalletPhone || '—')}</strong></div>
      <div><span style="color: var(--ink-muted);">المبلغ المتوقع:</span> <strong class="tabular">${formatCurrency(ord.total)}</strong></div>
    </div>
    <div style="max-height: 60vh; overflow: auto; border: 1px solid var(--border-stone); background: #fff; padding: 10px; text-align: center;">
      ${
        imgSrc
          ? `<img src="${escapeHtml(imgSrc)}" alt="إيصال ${escapeHtml(ord.orderCode)}" style="max-width: 100%; height: auto; margin-inline: auto;" />`
          : `<p style="color: var(--ink-muted);">لا توجد صورة إيصال مرفقة.</p>`
      }
    </div>
    ${
      imgSrc
        ? `<a href="${escapeHtml(imgSrc)}" download="receipt-${escapeHtml(ord.orderCode)}.png" class="btn-editorial-primary" style="text-align: center;">تحميل صورة الإيصال</a>`
        : ''
    }
  `;
  modal.classList.remove('hidden');
}

function openRejectModal(ord) {
  state.pendingRejectOrderId = ord.id;
  document.getElementById('reject-order-label').textContent = `الطلب: ${ord.orderCode} (${ord.customerName})`;
  document.getElementById('reject-reason-input').value = '';
  document.getElementById('reject-modal').classList.remove('hidden');
}

// ==================== 80MM THERMAL RECEIPT PRINT ====================
function printThermalReceipt(ord) {
  const container = document.getElementById('printable-receipt-container');
  container.innerHTML = `
    <div style="text-align: center; border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 6px;">
      <div style="font-family: var(--font-display); font-size: 18px; font-weight: 900; letter-spacing: 3px;">NOAH</div>
      <div style="font-size: 11px;">بدل رجالية فاخرة — فاتورة طلب</div>
    </div>
    <div style="margin-bottom: 6px;">
      <div><strong>رقم الطلب:</strong> ${escapeHtml(ord.orderCode)}</div>
      <div><strong>التاريخ:</strong> ${escapeHtml(formatDateTime(ord.createdAt))}</div>
      <div><strong>العميل:</strong> ${escapeHtml(ord.customerName)}</div>
      <div><strong>الهاتف:</strong> <span dir="ltr">${escapeHtml(ord.customerPhone)}</span></div>
      <div><strong>العنوان:</strong> ${escapeHtml(ord.deliveryAddress)}</div>
      <div><strong>الدفع:</strong> ${escapeHtml(ord.paymentMethodLabel)} ${
    ord.senderWalletPhone ? `(${escapeHtml(ord.senderWalletPhone)})` : ''
  }</div>
    </div>
    <table style="width: 100%; border-collapse: collapse; border-top: 1px dashed #000; border-bottom: 1px dashed #000; margin-bottom: 6px;">
      <thead>
        <tr>
          <th style="text-align: start; padding: 4px 0;">الصنف</th>
          <th style="text-align: center; padding: 4px 0;">ك</th>
          <th style="text-align: end; padding: 4px 0;">السعر</th>
        </tr>
      </thead>
      <tbody>
        ${(ord.items || [])
          .map(
            (it) => `
          <tr>
            <td style="padding: 3px 0;">${escapeHtml(it.productName)}</td>
            <td style="text-align: center;">${it.quantity}</td>
            <td style="text-align: end;">${formatCurrency(it.lineTotal)}</td>
          </tr>
        `
          )
          .join('')}
      </tbody>
    </table>
    <div style="display: flex; justify-content: space-between;"><span>المجموع الفرعي:</span><span>${formatCurrency(ord.subtotal)}</span></div>
    <div style="display: flex; justify-content: space-between;"><span>التوصيل:</span><span>${formatCurrency(ord.deliveryFee)}</span></div>
    <div style="display: flex; justify-content: space-between; font-weight: 700; font-size: 14px; border-top: 1px solid #000; margin-top: 4px; padding-top: 4px;">
      <span>الإجمالي:</span><span>${formatCurrency(ord.total)}</span>
    </div>
    <div style="text-align: center; border-top: 1px dashed #000; margin-top: 8px; padding-top: 6px; font-size: 11px;">
      <div>خدمة العملاء: <span dir="ltr">${escapeHtml(DEFAULT_CS_PHONE)}</span></div>
      <div>شكراً لاختياركم دار نوح</div>
    </div>
  `;
  window.print();
}

// ==================== TAB 2: ARCHIVED ORDERS ====================
function renderArchiveTab() {
  const container = document.getElementById('tab-archive');
  const archived = state.orders.filter((o) => o.isArchived);

  // Clean stale selected IDs
  const archivedIdSet = new Set(archived.map((o) => o.id));
  for (const id of Array.from(state.selectedArchiveIds)) {
    if (!archivedIdSet.has(id)) state.selectedArchiveIds.delete(id);
  }

  const allSelected = archived.length > 0 && state.selectedArchiveIds.size === archived.length;

  container.innerHTML = `
    <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px;">
      <h2 style="margin: 0;">[ الأرشيف ] (<span class="tabular">${archived.length}</span>)</h2>
      <div style="display: flex; flex-wrap: wrap; gap: 10px;">
        <button id="arch-delete-selected" type="button" class="btn-editorial-secondary" ${
          state.selectedArchiveIds.size === 0 ? 'disabled' : ''
        } style="color: #b91c1c; border-color: #b91c1c;">
          حذف المحدد (<span class="tabular">${state.selectedArchiveIds.size}</span>)
        </button>
        <button id="arch-clear-all" type="button" class="btn-editorial-primary" ${
          archived.length === 0 ? 'disabled' : ''
        } style="background: #b91c1c; border-color: #b91c1c;">
          إفراغ الأرشيف بالكامل
        </button>
      </div>
    </div>

    ${
      archived.length === 0
        ? `<div class="empty-catalog-box">لا توجد طلبات مؤرشفة حالياً.</div>`
        : `
      <div class="chef-table-wrap">
        <table class="chef-table">
          <thead>
            <tr>
              <th><input id="arch-select-all" type="checkbox" ${allSelected ? 'checked' : ''} aria-label="تحديد الكل" /></th>
              <th>رقم الطلب</th>
              <th>العميل</th>
              <th>الحالة</th>
              <th>الدفع / المحفظة</th>
              <th>الإجمالي</th>
              <th>التاريخ</th>
              <th>إجراءات</th>
            </tr>
          </thead>
          <tbody id="archive-tbody"></tbody>
        </table>
      </div>
    `
    }
  `;

  container.querySelector('#arch-delete-selected')?.addEventListener('click', () => {
    const ids = Array.from(state.selectedArchiveIds);
    if (ids.length === 0) return;
    openDeleteConfirmModal(
      `هل أنت متأكد من الحذف النهائي لعدد ${ids.length} طلبات؟ سيتم حذفها نهائياً من الأرشيف ومن سجل طلبات العملاء.`,
      async () => {
        await bulkDeleteArchive({ ids });
      }
    );
  });

  container.querySelector('#arch-clear-all')?.addEventListener('click', () => {
    openDeleteConfirmModal(
      'هل أنت متأكد من إفراغ الأرشيف بالكامل نهائياً؟ لن يتمكن العملاء من رؤية هذه الطلبات بعد الحذف.',
      async () => {
        await bulkDeleteArchive({ clearAllArchive: true });
      }
    );
  });

  const selectAll = container.querySelector('#arch-select-all');
  selectAll?.addEventListener('change', (e) => {
    if (e.target.checked) {
      archived.forEach((o) => state.selectedArchiveIds.add(o.id));
    } else {
      state.selectedArchiveIds.clear();
    }
    renderArchiveTab();
  });

  const tbody = container.querySelector('#archive-tbody');
  if (!tbody) return;

  for (const ord of archived) {
    const meta = STATUS_META[ord.status] || STATUS_META.pending;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="checkbox" class="arch-row-cb" ${state.selectedArchiveIds.has(ord.id) ? 'checked' : ''} aria-label="تحديد ${escapeHtml(ord.orderCode)}" /></td>
      <td><strong class="en-serif tabular">${escapeHtml(ord.orderCode)}</strong></td>
      <td>
        <div>${escapeHtml(ord.customerName)}</div>
        <div style="font-size: 0.82rem; color: var(--ink-muted);" dir="ltr">${escapeHtml(ord.customerPhone)}</div>
      </td>
      <td><span class="status-label ${meta.className}">${escapeHtml(meta.label)}</span></td>
      <td>
        <div>${escapeHtml(ord.paymentMethodLabel)}</div>
        ${ord.senderWalletPhone ? `<div style="font-size: 0.82rem; color: var(--ink-muted);" dir="ltr">${escapeHtml(ord.senderWalletPhone)}</div>` : ''}
      </td>
      <td class="tabular"><strong>${formatCurrency(ord.total)}</strong></td>
      <td style="font-size: 0.85rem;">${escapeHtml(formatDateTime(ord.createdAt))}</td>
      <td>
        <div style="display: flex; gap: 6px; flex-wrap: wrap;">
          ${ord.receiptImage ? `<button type="button" class="btn-editorial-secondary arch-receipt-btn" style="padding: 5px 10px;">الإيصال</button>` : ''}
          <button type="button" class="btn-editorial-secondary arch-print-btn" style="padding: 5px 10px;">طباعة</button>
          <button type="button" class="btn-editorial-secondary arch-del-btn" style="padding: 5px 10px; color: #b91c1c; border-color: #b91c1c;">حذف</button>
        </div>
      </td>
    `;

    tr.querySelector('.arch-row-cb').addEventListener('change', (e) => {
      if (e.target.checked) state.selectedArchiveIds.add(ord.id);
      else state.selectedArchiveIds.delete(ord.id);
      renderArchiveTab();
    });
    tr.querySelector('.arch-receipt-btn')?.addEventListener('click', () => openReceiptModal(ord));
    tr.querySelector('.arch-print-btn').addEventListener('click', () => printThermalReceipt(ord));
    tr.querySelector('.arch-del-btn').addEventListener('click', () => {
      openDeleteConfirmModal(
        `تأكيد الحذف النهائي للطلب ${ord.orderCode}؟ سيتم إزالته من الأرشيف ومن طلبات العميل.`,
        async () => {
          const res = await chefFetch(`/api/chef/orders/${encodeURIComponent(ord.id)}`, {
            method: 'DELETE',
          });
          if (res.ok) {
            state.selectedArchiveIds.delete(ord.id);
            syncChannel?.postMessage({ type: 'ORDER_DELETED', ids: [ord.id] });
            await Promise.all([fetchChefOrders(), fetchAnalytics()]);
            renderArchiveTab();
          }
        }
      );
    });
    tbody.appendChild(tr);
  }
}

async function bulkDeleteArchive(payload) {
  const res = await chefFetch('/api/chef/orders/bulk-delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    state.selectedArchiveIds.clear();
    syncChannel?.postMessage({ type: 'ORDER_DELETED' });
    await Promise.all([fetchChefOrders(), fetchAnalytics()]);
    renderArchiveTab();
  } else {
    showChefToast('تعذر الحذف النهائي.');
  }
}

function openDeleteConfirmModal(message, onConfirm) {
  document.getElementById('delete-confirm-message').textContent = message;
  state.pendingDeleteAction = onConfirm;
  document.getElementById('confirm-delete-modal').classList.remove('hidden');
}

// ==================== TAB 3: SALES & PROFITS ANALYTICS ====================
function renderAnalyticsTab() {
  const container = document.getElementById('tab-analytics');
  const data = state.analyticsData;
  const kpis = data?.kpis || {
    totalSalesRevenue: 0,
    totalNetProfit: 0,
    profitMargin: 0,
    completedOrdersCount: 0,
    totalItemsSold: 0,
  };
  const completedOrders = data?.completedOrders || [];
  const soldProductsLog = data?.soldProductsLog || [];

  const totalLogQty = soldProductsLog.reduce((s, r) => s + (Number(r.quantity) || 0), 0);
  const totalLogRevenue = soldProductsLog.reduce((s, r) => s + (Number(r.lineTotal) || 0), 0);
  const totalLogProfit = soldProductsLog.reduce((s, r) => s + (Number(r.totalProductProfit) || 0), 0);

  container.innerHTML = `
    <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px;">
      <h2 style="margin: 0;">[ تحليلات المبيعات والأرباح ]</h2>
      <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
        <button type="button" class="cat-pill-btn ${state.analyticsPeriod === 'today' ? 'active' : ''}" data-period="today">اليوم</button>
        <button type="button" class="cat-pill-btn ${state.analyticsPeriod === '7d' ? 'active' : ''}" data-period="7d">آخر 7 أيام</button>
        <button type="button" class="cat-pill-btn ${state.analyticsPeriod === '30d' ? 'active' : ''}" data-period="30d">آخر 30 يوماً</button>
        <button id="analytics-reset-btn" type="button" class="btn-editorial-secondary" style="color: #b91c1c; border-color: #b91c1c;">
          إعادة ضبط نقطة البداية
        </button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">إجمالي إيرادات المبيعات</div>
        <div class="kpi-value tabular">${formatCurrency(kpis.totalSalesRevenue)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">صافي الربح الموحد</div>
        <div class="kpi-value tabular" style="color: var(--status-finished);">${formatCurrency(kpis.totalNetProfit)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">هامش الربح</div>
        <div class="kpi-value tabular">${kpis.profitMargin}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">الطلبات المكتملة</div>
        <div class="kpi-value tabular">${kpis.completedOrdersCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">إجمالي القطع المباعة</div>
        <div class="kpi-value tabular">${kpis.totalItemsSold}</div>
      </div>
    </div>

    <div style="display: flex; gap: 10px; margin-bottom: 16px;">
      <button type="button" class="cat-pill-btn ${state.analyticsSubTab === 'orders' ? 'active' : ''}" data-subtab="orders">
        جدول الطلبات المكتملة (<span class="tabular">${completedOrders.length}</span>)
      </button>
      <button type="button" class="cat-pill-btn ${state.analyticsSubTab === 'products' ? 'active' : ''}" data-subtab="products">
        سجل المنتجات المباعة (<span class="tabular">${soldProductsLog.length}</span>)
      </button>
    </div>

    <div id="analytics-subtab-body"></div>
  `;

  container.querySelectorAll('[data-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.analyticsPeriod = btn.dataset.period;
      fetchAnalytics();
    });
  });

  container.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.analyticsSubTab = btn.dataset.subtab;
      renderAnalyticsTab();
    });
  });

  container.querySelector('#analytics-reset-btn').addEventListener('click', () => {
    openDeleteConfirmModal(
      'هل تريد إعادة ضبط خط الأساس لحسابات المبيعات والأرباح من هذه اللحظة؟ لن يتم حذف الطلبات السابقة.',
      async () => {
        const res = await chefFetch('/api/chef/sales-profits/reset', { method: 'POST' });
        if (res.ok) {
          showChefToast('تم إعادة ضبط فترة احتساب الأرباح.');
          await fetchAnalytics();
        }
      }
    );
  });

  const subBody = container.querySelector('#analytics-subtab-body');
  if (state.analyticsSubTab === 'orders') {
    if (completedOrders.length === 0) {
      subBody.innerHTML = `<div class="empty-catalog-box">لا توجد طلبات مكتملة في الفترة المحددة.</div>`;
      return;
    }
    subBody.innerHTML = `
      <div class="chef-table-wrap">
        <table class="chef-table">
          <thead>
            <tr>
              <th>رقم الطلب</th>
              <th>العميل والهاتف</th>
              <th>المنتجات المباعة</th>
              <th>الدفع / المحفظة</th>
              <th>الإجمالي</th>
              <th>وقت الإتمام</th>
              <th>طباعة</th>
            </tr>
          </thead>
          <tbody id="an-orders-tbody"></tbody>
        </table>
      </div>
    `;
    const tbody = subBody.querySelector('#an-orders-tbody');
    completedOrders.forEach((ord) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong class="en-serif tabular">${escapeHtml(ord.orderCode)}</strong></td>
        <td>
          <div>${escapeHtml(ord.customerName)}</div>
          <div style="font-size: 0.82rem; color: var(--ink-muted);" dir="ltr">${escapeHtml(ord.customerPhone)}</div>
        </td>
        <td>${(ord.items || []).map((i) => `${escapeHtml(i.productName)} (×${i.quantity})`).join('، ')}</td>
        <td>
          <div>${escapeHtml(ord.paymentMethodLabel)}</div>
          ${ord.senderWalletPhone ? `<div style="font-size: 0.82rem; color: var(--ink-muted);" dir="ltr">${escapeHtml(ord.senderWalletPhone)}</div>` : ''}
        </td>
        <td class="tabular"><strong>${formatCurrency(ord.total)}</strong></td>
        <td style="font-size: 0.84rem;">${escapeHtml(formatDateTime(ord.finishedAt || ord.updatedAt))}</td>
        <td><button type="button" class="btn-editorial-secondary an-print-btn" style="padding: 5px 10px;">طباعة</button></td>
      `;
      tr.querySelector('.an-print-btn').addEventListener('click', () => printThermalReceipt(ord));
      tbody.appendChild(tr);
    });
  } else {
    if (soldProductsLog.length === 0) {
      subBody.innerHTML = `<div class="empty-catalog-box">لا توجد مبيعات منتجات مسجلة في الفترة المحددة.</div>`;
      return;
    }
    subBody.innerHTML = `
      <div class="chef-table-wrap">
        <table class="chef-table">
          <thead>
            <tr>
              <th>المنتج</th>
              <th>القسم</th>
              <th>الكمية</th>
              <th>سعر الوحدة</th>
              <th>إجمالي السطر</th>
              <th>ربح الوحدة / الإجمالي</th>
              <th>رقم الطلب</th>
              <th>وقت البيع</th>
            </tr>
          </thead>
          <tbody>
            ${soldProductsLog
              .map(
                (row) => `
              <tr>
                <td><strong class="en-serif">${escapeHtml(row.productName)}</strong></td>
                <td>${escapeHtml(row.category)}</td>
                <td class="tabular">${row.quantity}</td>
                <td class="tabular">${formatCurrency(row.unitPrice)}</td>
                <td class="tabular"><strong>${formatCurrency(row.lineTotal)}</strong></td>
                <td class="tabular">${formatCurrency(row.unitProfit)} / <strong style="color: var(--status-finished);">${formatCurrency(row.totalProductProfit)}</strong></td>
                <td class="en-serif tabular">${escapeHtml(row.orderCode)}</td>
                <td style="font-size: 0.84rem;">${escapeHtml(formatDateTime(row.saleTime))}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
          <tfoot>
            <tr style="background: var(--bg-stone); font-weight: 700;">
              <td colspan="2">الإجماليات</td>
              <td class="tabular">${totalLogQty}</td>
              <td>—</td>
              <td class="tabular">${formatCurrency(totalLogRevenue)}</td>
              <td class="tabular" style="color: var(--status-finished);">${formatCurrency(totalLogProfit)}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;
  }
}

// ==================== TAB 4: STORE SETTINGS & CATALOG PREVIEW ====================
function renderSettingsTab() {
  const container = document.getElementById('tab-settings');
  const s = state.settings;

  container.innerHTML = `
    <div style="display: grid; gap: 28px;">
      <div style="padding: 24px; background: #f5f3ed; border: 1px solid var(--border-stone-strong);">
        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px;">
          <h2 style="margin: 0;">[ إعدادات تشغيل المتجر ]</h2>
          <span class="status-label ${s.isOpen ? 'status-finished' : 'status-rejected'}">
            ${s.isOpen ? 'المتجر مفتوح حالياً' : 'المتجر مغلق حالياً'}
          </span>
        </div>

        <form id="store-settings-form" style="display: grid; gap: 16px;">
          <div style="display: flex; align-items: center; gap: 12px;">
            <input id="set-is-open" type="checkbox" ${s.isOpen ? 'checked' : ''} style="width: 20px; height: 20px;" />
            <label for="set-is-open" class="form-label" style="margin: 0;">تفعيل استقبال الطلبات (المتجر مفتوح)</label>
          </div>

          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px;">
            <div class="form-field">
              <label class="form-label" for="set-open-time">موعد الافتتاح</label>
              <input id="set-open-time" type="text" class="editorial-input tabular" value="${escapeHtml(s.openTime)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="set-close-time">موعد الإغلاق</label>
              <input id="set-close-time" type="text" class="editorial-input tabular" value="${escapeHtml(s.closeTime)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="set-delivery-fee">رسوم التوصيل للمنزل (ج.م)</label>
              <input id="set-delivery-fee" type="number" min="0" step="1" class="editorial-input tabular" value="${Number(s.homeDeliveryFee) || 0}" />
            </div>
          </div>

          <div class="form-field">
            <label class="form-label" for="set-custom-note">رسالة مخصصة للعملاء (تظهر عند الإغلاق)</label>
            <textarea id="set-custom-note" class="editorial-textarea" rows="2" placeholder="مثال: المتجر في إجازة رسمية وسيتم العودة غداً...">${escapeHtml(s.customNote)}</textarea>
          </div>

          <div style="display: flex; align-items: center; gap: 12px;">
            <button type="submit" class="btn-editorial-primary">حفظ إعدادات المتجر</button>
            <span id="settings-dirty-hint" class="${state.settingsDirty ? '' : 'hidden'}" style="font-size: 0.88rem; color: var(--status-pending); font-weight: 700;">
              توجد تعديلات غير محفوظة
            </span>
          </div>
        </form>
      </div>

      <div>
        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px;">
          <h2 style="margin: 0;">[ معاينة الكتالوج المتزامن من Google Sheets ]</h2>
          <button id="chef-refresh-sheets-btn" type="button" class="btn-editorial-secondary">
            تحديث من Google Sheets
          </button>
        </div>

        ${
          state.catalog.length === 0
            ? `<div class="empty-catalog-box">الكتالوج فارغ أو لم يتم تحميله بعد.</div>`
            : `
          <div class="chef-table-wrap">
            <table class="chef-table">
              <thead>
                <tr>
                  <th>الصورة</th>
                  <th>اسم المنتج</th>
                  <th>القسم</th>
                  <th>السعر</th>
                  <th>الوصف</th>
                </tr>
              </thead>
              <tbody>
                ${state.catalog
                  .map(
                    (p) => `
                  <tr>
                    <td>
                      <img
                        src="${escapeHtml(safeUrl(p.primaryImage) || NOAH_LOGO_URL)}"
                        alt="${escapeHtml(p.name)}"
                        style="width: 52px; height: 52px; object-fit: contain; background: var(--bg-stone); padding: 3px;"
                        referrerpolicy="no-referrer"
                      />
                    </td>
                    <td><strong class="en-serif">${escapeHtml(p.name)}</strong></td>
                    <td>${escapeHtml(p.category)}</td>
                    <td class="tabular"><strong>${formatCurrency(p.price)}</strong></td>
                    <td style="max-width: 380px; color: var(--ink-muted);">${escapeHtml(p.description)}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        }
      </div>
    </div>
  `;

  const markDirty = () => {
    state.settingsDirty = true;
    container.querySelector('#settings-dirty-hint')?.classList.remove('hidden');
  };
  container.querySelector('#set-is-open').addEventListener('change', (e) => {
    state.settings.isOpen = e.target.checked;
    markDirty();
  });
  container.querySelector('#set-open-time').addEventListener('input', (e) => {
    state.settings.openTime = e.target.value;
    markDirty();
  });
  container.querySelector('#set-close-time').addEventListener('input', (e) => {
    state.settings.closeTime = e.target.value;
    markDirty();
  });
  container.querySelector('#set-delivery-fee').addEventListener('input', (e) => {
    state.settings.homeDeliveryFee = Number(e.target.value) || 0;
    markDirty();
  });
  container.querySelector('#set-custom-note').addEventListener('input', (e) => {
    state.settings.customNote = e.target.value;
    markDirty();
  });

  container.querySelector('#store-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await chefFetch('/api/chef/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        isOpen: state.settings.isOpen,
        openTime: state.settings.openTime,
        closeTime: state.settings.closeTime,
        customNote: state.settings.customNote,
        homeDeliveryFee: state.settings.homeDeliveryFee,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showChefToast(data.error || 'تعذر حفظ الإعدادات.');
      return;
    }
    state.settings = data.settings;
    state.settingsDirty = false;
    syncChannel?.postMessage({ type: 'SETTINGS_UPDATED' });
    showChefToast('تم حفظ إعدادات المتجر وتحديث المتجر بنجاح.');
    renderSettingsTab();
  });

  container.querySelector('#chef-refresh-sheets-btn').addEventListener('click', async () => {
    showChefToast('جاري مزامنة جدول البيانات...');
    await fetchChefCatalog({ fresh: true });
    showChefToast('تم تحديث الكتالوج من Google Sheets.');
  });
}

// ==================== WIRE GLOBAL CHEF EVENTS ====================
function wireEvents() {
  // Unlock Web Audio on first user gesture
  document.addEventListener('pointerdown', unlockAudio, { once: true });

  // Auth form
  document.getElementById('toggle-pin-visibility').addEventListener('click', (e) => {
    const input = document.getElementById('chef-pin-input');
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    e.target.textContent = isPwd ? 'إخفاء' : 'إظهار';
  });

  document.getElementById('chef-auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    unlockAudio();
    const pin = document.getElementById('chef-pin-input').value.trim();
    const errBox = document.getElementById('chef-auth-error');
    errBox.classList.add('hidden');

    const endpoint = state.needsSetup ? '/api/chef/setup' : '/api/chef/auth';
    try {
      const res = await chefFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        errBox.textContent = data.error || 'فشل تسجيل الدخول.';
        errBox.classList.remove('hidden');
        return;
      }
      state.token = data.token || '';
      if (state.token) {
        localStorage.setItem(CHEF_TOKEN_KEY, state.token);
      }
      state.authenticated = true;
      state.needsSetup = false;
      document.getElementById('chef-pin-input').value = '';
      await enterDashboard();
    } catch {
      errBox.textContent = 'تعذر الاتصال بالخادم.';
      errBox.classList.remove('hidden');
    }
  });

  document.getElementById('chef-logout-btn').addEventListener('click', async () => {
    await chefFetch('/api/chef/logout', { method: 'POST' });
    handleForceLogout();
  });

  document.getElementById('sound-toggle-btn').addEventListener('click', () => {
    unlockAudio();
    state.soundMuted = !state.soundMuted;
    localStorage.setItem(SOUND_MUTED_KEY, state.soundMuted ? '1' : '0');
    updateSoundButtonUI();
    if (!state.soundMuted) {
      playNotificationChime();
    }
  });

  document.querySelectorAll('.chef-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      renderCurrentTab();
    });
  });

  // Modals close handlers
  document.getElementById('receipt-modal-close').addEventListener('click', () => {
    document.getElementById('receipt-modal').classList.add('hidden');
  });
  document.getElementById('receipt-modal').addEventListener('click', (e) => {
    if (e.target.id === 'receipt-modal') document.getElementById('receipt-modal').classList.add('hidden');
  });

  document.getElementById('reject-modal-close').addEventListener('click', () => {
    document.getElementById('reject-modal').classList.add('hidden');
  });
  document.getElementById('reject-cancel-btn').addEventListener('click', () => {
    document.getElementById('reject-modal').classList.add('hidden');
  });
  document.getElementById('reject-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const reason = document.getElementById('reject-reason-input').value.trim();
    if (!reason || !state.pendingRejectOrderId) return;
    document.getElementById('reject-modal').classList.add('hidden');
    await patchOrder(state.pendingRejectOrderId, { status: 'rejected', rejectionReason: reason });
    state.pendingRejectOrderId = null;
  });

  document.getElementById('delete-modal-close').addEventListener('click', () => {
    document.getElementById('confirm-delete-modal').classList.add('hidden');
  });
  document.getElementById('delete-cancel-btn').addEventListener('click', () => {
    document.getElementById('confirm-delete-modal').classList.add('hidden');
  });
  document.getElementById('delete-confirm-btn').addEventListener('click', async () => {
    document.getElementById('confirm-delete-modal').classList.add('hidden');
    if (typeof state.pendingDeleteAction === 'function') {
      const fn = state.pendingDeleteAction;
      state.pendingDeleteAction = null;
      await fn();
    }
  });

  if (syncChannel) {
    syncChannel.addEventListener('message', (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'ORDER_CREATED') {
        fetchChefOrders();
      }
    });
  }
}

async function init() {
  wireEvents();
  await checkAuthStatus();

  // Poll orders every 4 seconds & settings every 5 seconds
  setInterval(fetchChefOrders, 4000);
  setInterval(fetchChefSettings, 5000);
}

init();
