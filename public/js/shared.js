export const NOAH_LOGO_URL =
  'https://res.cloudinary.com/h74mxqsb/image/upload/v1796162267/noah_logo_aoh7j8.png';
export const NOAH_HERO_MODEL_URL =
  'https://res.cloudinary.com/h74mxqsb/image/upload/v1796136012/watermarked_img_11869473946349137966-Photoroom_oblx1v.png';
export const DEFAULT_CS_PHONE = '0 12 3456789';
export const DEFAULT_TRANSFER_PHONE = '0123456789';
export const SYNC_CHANNEL_NAME = 'noah_store_sync';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export function formatCurrency(amount) {
  const num = Number(amount) || 0;
  return `${num.toLocaleString('en-US')} ج.م`;
}

export function formatCurrencyHtml(amount) {
  const num = Number(amount) || 0;
  return `<span class="price-num">${num.toLocaleString('en-US')}</span><span class="price-currency"> ج.م</span>`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const STATUS_META = {
  pending: { label: 'قيد الانتظار', className: 'status-pending' },
  in_progress: { label: 'قيد التجهيز', className: 'status-in_progress' },
  finished: { label: 'تم التسليم والانتهاء', className: 'status-finished' },
  rejected: { label: 'مرفوض', className: 'status-rejected' },
};

export const PAYMENT_OPTIONS = [
  {
    id: 'vodafone_cash',
    label: 'فودافون كاش',
    color: '#c81e1e',
    svg: `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="12" fill="#c81e1e"/><path d="M14.8 7.2c-3.1.2-5.4 2.7-5.4 5.9 0 3.1 2.2 5.4 5.1 5.4 2.4 0 4.3-1.6 4.3-3.9 0-2.1-1.5-3.6-3.5-3.6-1.3 0-2.3.7-2.8 1.6.1-2.1 1.2-3.9 2.3-5.4z" fill="#fff"/></svg>`,
  },
  {
    id: 'instapay',
    label: 'إنستاباي',
    color: '#5b21b6',
    svg: `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect width="26" height="26" rx="5" fill="#5b21b6"/><path d="M7 15.5L13.5 6.5l-1 5.2H19L12.5 20.5l1-5H7z" fill="#fff"/></svg>`,
  },
  {
    id: 'orange_cash',
    label: 'أورانج كاش',
    color: '#d97706',
    svg: `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect width="26" height="26" rx="4" fill="#d97706"/><rect x="6" y="16" width="14" height="3.5" fill="#fff"/><circle cx="13" cy="10" r="3.5" fill="#fff"/></svg>`,
  },
  {
    id: 'etisalat_cash',
    label: 'اتصالات كاش',
    color: '#15803d',
    svg: `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="12" fill="#15803d"/><path d="M8.5 13c0-2.5 2-4.5 4.5-4.5 2 0 3.7 1.3 4.3 3.1h-4.7v2.4h4.7c-.6 1.8-2.3 3.1-4.3 3.1-2.5 0-4.5-2-4.5-4.1z" fill="#fff"/></svg>`,
  },
  {
    id: 'cod',
    label: 'الدفع عند الاستلام (كاش)',
    color: '#141414',
    svg: `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect x="2" y="6" width="22" height="14" rx="2" fill="none" stroke="#141414" stroke-width="2"/><circle cx="13" cy="13" r="3" fill="#141414"/></svg>`,
  },
];

export function getPaymentOption(id) {
  return PAYMENT_OPTIONS.find((p) => p.id === id) || PAYMENT_OPTIONS[4];
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = String(text || '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }
}

export function createSyncChannel() {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(SYNC_CHANNEL_NAME);
  } catch {
    return null;
  }
}

export function buildWhatsappUrl(phoneRaw, message) {
  const digits = String(phoneRaw || DEFAULT_CS_PHONE).replace(/[^\d]/g, '');
  const intl = digits.startsWith('0') ? `20${digits.slice(1)}` : digits;
  return `https://wa.me/${intl}?text=${encodeURIComponent(message || '')}`;
}
