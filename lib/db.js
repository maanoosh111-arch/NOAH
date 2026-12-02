import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');

const DEFAULT_SETTINGS = {
  isOpen: true,
  openTime: '10:00',
  closeTime: '23:00',
  customNote: '',
  homeDeliveryFee: 80,
  analyticsResetAt: null,
  updatedAt: new Date().toISOString(),
};

let supabase = null;
let useSupabase = false;

let memoryStore = {
  orders: [],
  settings: { ...DEFAULT_SETTINGS },
  adminConfig: { pinHash: null },
  lastOrderSeq: 1000,
};

function ensureLocalStoreLoaded() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      memoryStore = {
        orders: Array.isArray(parsed.orders) ? parsed.orders : [],
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        adminConfig: parsed.adminConfig || { pinHash: null },
        lastOrderSeq: Number(parsed.lastOrderSeq) || 1000,
      };
    } else {
      persistLocalStore();
    }
  } catch (err) {
    console.warn('[DB] Local store load fallback:', err.message);
  }
}

function persistLocalStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(memoryStore, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (err) {
    console.error('[DB] Failed to persist local store:', err.message);
  }
}

function rowToOrder(row) {
  return {
    id: row.id,
    orderCode: row.order_code,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    deliveryAddress: row.delivery_address,
    notes: row.notes || '',
    items: Array.isArray(row.items) ? row.items : [],
    subtotal: Number(row.subtotal) || 0,
    deliveryFee: Number(row.delivery_fee) || 0,
    total: Number(row.total) || 0,
    paymentMethod: row.payment_method,
    paymentMethodLabel: row.payment_method_label,
    senderWalletPhone: row.sender_wallet_phone || '',
    receiptImage: row.receipt_image || '',
    status: row.status || 'pending',
    rejectionReason: row.rejection_reason || '',
    isPaid: Boolean(row.is_paid),
    isArchived: Boolean(row.is_archived),
    isDeletedFromArchive: Boolean(row.is_deleted_from_archive),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at || null,
  };
}

function orderToRow(order) {
  return {
    id: order.id,
    order_code: order.orderCode,
    customer_name: order.customerName,
    customer_phone: order.customerPhone,
    delivery_address: order.deliveryAddress,
    notes: order.notes || '',
    items: order.items || [],
    subtotal: Number(order.subtotal) || 0,
    delivery_fee: Number(order.deliveryFee) || 0,
    total: Number(order.total) || 0,
    payment_method: order.paymentMethod,
    payment_method_label: order.paymentMethodLabel,
    sender_wallet_phone: order.senderWalletPhone || '',
    receipt_image: order.receiptImage || '',
    status: order.status || 'pending',
    rejection_reason: order.rejectionReason || '',
    is_paid: Boolean(order.isPaid),
    is_archived: Boolean(order.isArchived),
    is_deleted_from_archive: Boolean(order.isDeletedFromArchive),
    created_at: order.createdAt,
    updated_at: order.updatedAt,
    finished_at: order.finishedAt || null,
  };
}

export async function initDatabase() {
  ensureLocalStoreLoaded();

  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();

  if (url && key) {
    try {
      supabase = createClient(url, key, { auth: { persistSession: false } });
      const { data: settingsRow, error: settingsErr } = await supabase
        .from('noah_store_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle();

      if (settingsErr) {
        console.warn('[Supabase] Settings table query warning, using local store fallback:', settingsErr.message);
        useSupabase = false;
        return;
      }

      if (settingsRow) {
        memoryStore.settings = {
          isOpen: Boolean(settingsRow.is_open),
          openTime: settingsRow.open_time || '10:00',
          closeTime: settingsRow.close_time || '23:00',
          customNote: settingsRow.custom_note || '',
          homeDeliveryFee: Number(settingsRow.home_delivery_fee) || 0,
          analyticsResetAt: settingsRow.analytics_reset_at || null,
          updatedAt: settingsRow.updated_at || new Date().toISOString(),
        };
      } else {
        await supabase.from('noah_store_settings').upsert({
          id: 1,
          is_open: memoryStore.settings.isOpen,
          open_time: memoryStore.settings.openTime,
          close_time: memoryStore.settings.closeTime,
          custom_note: memoryStore.settings.customNote,
          home_delivery_fee: memoryStore.settings.homeDeliveryFee,
          analytics_reset_at: memoryStore.settings.analyticsResetAt,
          updated_at: memoryStore.settings.updatedAt,
        });
      }

      const { data: orderRows, error: ordersErr } = await supabase
        .from('noah_orders')
        .select('*')
        .order('created_at', { ascending: false });

      if (!ordersErr && Array.isArray(orderRows)) {
        memoryStore.orders = orderRows.map(rowToOrder);
        let maxSeq = 1000;
        for (const o of memoryStore.orders) {
          const m = String(o.orderCode || '').match(/ORD-(\d+)/);
          if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
        }
        memoryStore.lastOrderSeq = maxSeq;
      }

      const { data: adminRow } = await supabase
        .from('noah_admin_config')
        .select('*')
        .eq('id', 1)
        .maybeSingle();
      if (adminRow && adminRow.pin_hash) {
        memoryStore.adminConfig.pinHash = adminRow.pin_hash;
      }

      useSupabase = true;
      persistLocalStore();
      console.log('[DB] Synchronized with Supabase.');
    } catch (err) {
      console.warn('[DB] Supabase init failed, using local JSON persistence:', err.message);
      useSupabase = false;
    }
  } else {
    console.log('[DB] Supabase env vars not configured; persisting reliably to local JSON store.');
  }
}

export async function getSettings() {
  if (useSupabase && supabase) {
    const { data, error } = await supabase
      .from('noah_store_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();
    if (!error && data) {
      memoryStore.settings = {
        isOpen: Boolean(data.is_open),
        openTime: data.open_time || '10:00',
        closeTime: data.close_time || '23:00',
        customNote: data.custom_note || '',
        homeDeliveryFee: Number(data.home_delivery_fee) || 0,
        analyticsResetAt: data.analytics_reset_at || null,
        updatedAt: data.updated_at || new Date().toISOString(),
      };
      persistLocalStore();
    }
  }
  return { ...memoryStore.settings };
}

export async function updateSettings(patch) {
  const next = {
    ...memoryStore.settings,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  memoryStore.settings = next;
  persistLocalStore();

  if (useSupabase && supabase) {
    const { error } = await supabase.from('noah_store_settings').upsert({
      id: 1,
      is_open: next.isOpen,
      open_time: next.openTime,
      close_time: next.closeTime,
      custom_note: next.customNote,
      home_delivery_fee: next.homeDeliveryFee,
      analytics_reset_at: next.analyticsResetAt,
      updated_at: next.updatedAt,
    });
    if (error) {
      console.error('[Supabase] updateSettings error:', error.message);
    }
  }

  return { ...next };
}

export async function getOrders({ includeDeleted = false } = {}) {
  if (useSupabase && supabase) {
    const { data, error } = await supabase
      .from('noah_orders')
      .select('*')
      .order('created_at', { ascending: false });
    if (!error && Array.isArray(data)) {
      memoryStore.orders = data.map(rowToOrder);
      persistLocalStore();
    }
  }

  const list = memoryStore.orders
    .filter((o) => (includeDeleted ? true : !o.isDeletedFromArchive))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return list;
}

export async function getOrderById(id) {
  const orders = await getOrders({ includeDeleted: true });
  return orders.find((o) => o.id === id) || null;
}

export async function createOrder(orderPayload) {
  let maxSeq = memoryStore.lastOrderSeq || 1000;
  for (const o of memoryStore.orders) {
    const m = String(o.orderCode || '').match(/ORD-(\d+)/);
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  const nextSeq = maxSeq + 1;
  memoryStore.lastOrderSeq = nextSeq;

  const now = new Date().toISOString();
  const order = {
    ...orderPayload,
    id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    orderCode: `ORD-${nextSeq}`,
    status: 'pending',
    rejectionReason: '',
    isPaid: false,
    isArchived: false,
    isDeletedFromArchive: false,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  };

  memoryStore.orders.unshift(order);
  persistLocalStore();

  if (useSupabase && supabase) {
    const { error } = await supabase.from('noah_orders').insert(orderToRow(order));
    if (error) {
      console.error('[Supabase] createOrder error:', error.message);
    }
  }

  return order;
}

export async function updateOrder(id, patch) {
  const idx = memoryStore.orders.findIndex((o) => o.id === id);
  if (idx === -1) return null;

  const updated = {
    ...memoryStore.orders[idx],
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  memoryStore.orders[idx] = updated;
  persistLocalStore();

  if (useSupabase && supabase) {
    const { error } = await supabase
      .from('noah_orders')
      .update(orderToRow(updated))
      .eq('id', id);
    if (error) {
      console.error('[Supabase] updateOrder error:', error.message);
    }
  }

  return updated;
}

export async function softDeleteArchivedOrders(ids) {
  const idSet = new Set(ids);
  const now = new Date().toISOString();
  const affected = [];

  for (let i = 0; i < memoryStore.orders.length; i++) {
    const ord = memoryStore.orders[i];
    if (idSet.has(ord.id) && ord.isArchived) {
      memoryStore.orders[i] = {
        ...ord,
        isDeletedFromArchive: true,
        updatedAt: now,
      };
      affected.push(ord.id);
    }
  }
  persistLocalStore();

  if (useSupabase && supabase && affected.length > 0) {
    const { error } = await supabase
      .from('noah_orders')
      .update({ is_deleted_from_archive: true, updated_at: now })
      .in('id', affected);
    if (error) {
      console.error('[Supabase] softDeleteArchivedOrders error:', error.message);
    }
  }

  return affected;
}

export async function getAdminPinHash() {
  if (useSupabase && supabase) {
    const { data, error } = await supabase
      .from('noah_admin_config')
      .select('pin_hash')
      .eq('id', 1)
      .maybeSingle();
    if (!error && data && data.pin_hash) {
      memoryStore.adminConfig.pinHash = data.pin_hash;
      persistLocalStore();
    }
  }
  return memoryStore.adminConfig?.pinHash || null;
}

export async function setAdminPinHashIfUnclaimed(pinHash) {
  if (memoryStore.adminConfig?.pinHash) {
    return false;
  }
  memoryStore.adminConfig = { pinHash };
  persistLocalStore();

  if (useSupabase && supabase) {
    await supabase.from('noah_admin_config').upsert({
      id: 1,
      pin_hash: pinHash,
      updated_at: new Date().toISOString(),
    });
  }
  return true;
}

export function sanitizeOrderForPublic(order) {
  return {
    id: order.id,
    orderCode: order.orderCode,
    customerName: order.customerName,
    deliveryAddress: order.deliveryAddress,
    notes: order.notes || '',
    items: (order.items || []).map((item) => ({
      productId: item.productId,
      productName: item.productName,
      category: item.category,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
      primaryImage: item.primaryImage || '',
    })),
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    total: order.total,
    paymentMethod: order.paymentMethod,
    paymentMethodLabel: order.paymentMethodLabel,
    senderWalletPhone: order.senderWalletPhone || '',
    hasReceipt: Boolean(order.receiptImage),
    status: order.status,
    rejectionReason: order.rejectionReason || '',
    isPaid: Boolean(order.isPaid),
    isArchived: Boolean(order.isArchived),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    finishedAt: order.finishedAt || null,
  };
}
