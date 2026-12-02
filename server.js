import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { getCatalog, sanitizeProductForPublic } from './lib/sheets.js';
import {
  initDatabase,
  getSettings,
  updateSettings,
  getOrders,
  getOrderById,
  createOrder,
  updateOrder,
  softDeleteArchivedOrders,
  sanitizeOrderForPublic,
} from './lib/db.js';
import {
  isPinConfigured,
  verifyChefPin,
  claimInitialChefPin,
  createSessionToken,
  extractTokenFromRequest,
  verifySessionToken,
  setSessionCookie,
  clearSessionCookie,
  requireChefAuth,
} from './lib/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT) || 3000;
const CUSTOMER_SERVICE_PHONE = (process.env.CUSTOMER_SERVICE_PHONE || '0 12 3456789').trim();
const TRANSFER_PHONE = (process.env.TRANSFER_PHONE || '0123456789').trim();

const PAYMENT_LABELS = {
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي (InstaPay)',
  orange_cash: 'أورانج كاش',
  etisalat_cash: 'اتصالات كاش',
  cod: 'الدفع عند الاستلام',
};

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024; // 8 MB

function validateReceiptDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return false;
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return false;
  const b64 = match[2];
  const approxBytes = Math.floor((b64.length * 3) / 4);
  return approxBytes > 0 && approxBytes <= MAX_RECEIPT_BYTES;
}

const app = express();
app.set('trust proxy', 1);

// At least 15 MB JSON body limit for payment receipt uploads
app.use(express.json({ limit: '16mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// Public Store Settings
app.get('/api/settings', async (_req, res) => {
  try {
    const settings = await getSettings();
    res.json({
      isOpen: Boolean(settings.isOpen),
      openTime: settings.openTime || '10:00',
      closeTime: settings.closeTime || '23:00',
      customNote: settings.customNote || '',
      homeDeliveryFee: Number(settings.homeDeliveryFee) || 0,
      customerServicePhone: CUSTOMER_SERVICE_PHONE,
      transferPhone: TRANSFER_PHONE,
      updatedAt: settings.updatedAt,
    });
  } catch (err) {
    console.error('[GET /api/settings]', err);
    res.status(500).json({ error: 'تعذر تحميل إعدادات المتجر.' });
  }
});

// Public Catalog (Cost and Profit stripped)
app.get('/api/products', async (req, res) => {
  try {
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    const catalog = await getCatalog({ fresh });
    res.json({
      products: catalog.products.map(sanitizeProductForPublic),
      categories: catalog.categories,
      fetchedAt: catalog.fetchedAt,
    });
  } catch (err) {
    console.error('[GET /api/products]', err);
    res.status(500).json({ error: 'تعذر مزامنة المنتجات من جدول البيانات.' });
  }
});

// Public Orders Tracking (active & archived until permanently deleted by admin)
app.get('/api/orders', async (_req, res) => {
  try {
    const orders = await getOrders({ includeDeleted: false });
    res.json({
      orders: orders.map(sanitizeOrderForPublic),
    });
  } catch (err) {
    console.error('[GET /api/orders]', err);
    res.status(500).json({ error: 'تعذر تحميل الطلبات.' });
  }
});

// Create Order (server-authoritative pricing, closed-store enforcement, profit snapshot)
app.post('/api/orders', async (req, res) => {
  try {
    const settings = await getSettings();
    if (!settings.isOpen) {
      return res.status(403).json({
        error: 'المتجر مغلق حالياً ولا يمكن استقبال طلبات جديدة.',
        storeClosed: true,
        openTime: settings.openTime,
      });
    }

    const body = req.body || {};
    const customerName = String(body.customerName || '').trim();
    const customerPhone = String(body.customerPhone || '').trim();
    const deliveryAddress = String(body.deliveryAddress || '').trim();
    const notes = String(body.notes || '').trim().slice(0, 800);
    const paymentMethod = String(body.paymentMethod || '').trim();
    const senderWalletPhone = String(body.senderWalletPhone || '').trim();
    const receiptImage = body.receiptImage ? String(body.receiptImage).trim() : '';
    const requestedItems = Array.isArray(body.items) ? body.items : [];

    if (customerName.length < 2 || customerName.length > 120) {
      return res.status(400).json({ error: 'يرجى إدخال الاسم الكامل بشكل صحيح.' });
    }
    if (customerPhone.length < 7 || customerPhone.length > 30) {
      return res.status(400).json({ error: 'يرجى إدخال رقم هاتف صحيح.' });
    }
    if (deliveryAddress.length < 5 || deliveryAddress.length > 500) {
      return res.status(400).json({ error: 'يرجى إدخال عنوان التوصيل بالتفصيل.' });
    }
    if (!PAYMENT_LABELS[paymentMethod]) {
      return res.status(400).json({ error: 'طريقة الدفع المختارة غير صالحة.' });
    }
    if (requestedItems.length === 0) {
      return res.status(400).json({ error: 'سلة التسوق فارغة.' });
    }

    if (paymentMethod !== 'cod') {
      if (senderWalletPhone.length < 7 || senderWalletPhone.length > 30) {
        return res.status(400).json({ error: 'يرجى إدخال رقم المحفظة أو الحساب المحول منه.' });
      }
      if (!validateReceiptDataUrl(receiptImage)) {
        return res.status(400).json({
          error: 'يرجى إرفاق صورة إيصال التحويل بصيغة صالحة وبحد أقصى 8 ميجابايت.',
        });
      }
    }

    const catalog = await getCatalog({ fresh: false });
    const productById = new Map(catalog.products.map((p) => [p.id, p]));
    const productBySlug = new Map(catalog.products.map((p) => [p.slug, p]));

    const orderItems = [];
    let subtotal = 0;

    for (const rawItem of requestedItems) {
      const qty = Math.floor(Number(rawItem?.quantity));
      if (!Number.isFinite(qty) || qty < 1 || qty > 99) {
        return res.status(400).json({ error: 'كمية أحد المنتجات غير صالحة.' });
      }
      const product =
        productById.get(String(rawItem?.productId || '')) ||
        productBySlug.get(String(rawItem?.slug || ''));

      if (!product) {
        return res.status(400).json({
          error: 'أحد المنتجات لم يعد متوفراً في الكتالوج، يرجى تحديث الصفحة.',
        });
      }

      const unitPrice = Number(product.price) || 0;
      const lineTotal = unitPrice * qty;
      const unitProfitSnapshot = Number(product.profit ?? unitPrice);

      subtotal += lineTotal;
      orderItems.push({
        productId: product.id,
        slug: product.slug,
        productName: product.name,
        category: product.category,
        quantity: qty,
        unitPrice,
        lineTotal,
        unitProfitSnapshot,
        primaryImage: product.primaryImage || '',
      });
    }

    const deliveryFee = Math.max(0, Number(settings.homeDeliveryFee) || 0);
    const total = subtotal + deliveryFee;

    const created = await createOrder({
      customerName,
      customerPhone,
      deliveryAddress,
      notes,
      items: orderItems,
      subtotal,
      deliveryFee,
      total,
      paymentMethod,
      paymentMethodLabel: PAYMENT_LABELS[paymentMethod],
      senderWalletPhone: paymentMethod === 'cod' ? '' : senderWalletPhone,
      receiptImage: paymentMethod === 'cod' ? '' : receiptImage,
    });

    res.status(201).json({
      order: sanitizeOrderForPublic(created),
    });
  } catch (err) {
    console.error('[POST /api/orders]', err);
    res.status(500).json({ error: 'حدث خطأ أثناء إنشاء الطلب. يرجى المحاولة مرة أخرى.' });
  }
});

// ========================
// CHEF / ADMIN AUTH ROUTES
// ========================

app.get('/api/chef/auth/status', async (req, res) => {
  try {
    const pinInfo = await isPinConfigured();
    const token = extractTokenFromRequest(req);
    const authenticated = verifySessionToken(token);
    res.json({
      configured: pinInfo.configured,
      needsSetup: !pinInfo.configured,
      authenticated,
    });
  } catch (err) {
    console.error('[GET /api/chef/auth/status]', err);
    res.status(500).json({ error: 'تعذر التحقق من حالة الجلسة.' });
  }
});

app.post('/api/chef/setup', async (req, res) => {
  try {
    const pin = String(req.body?.pin || '').trim();
    const result = await claimInitialChefPin(pin);
    if (!result.ok) {
      const msg =
        result.reason === 'invalid_length'
          ? 'يجب أن يكون رمز الدخول 4 أحرف أو أرقام على الأقل.'
          : 'تم تعيين رمز الإدارة مسبقاً.';
      return res.status(400).json({ error: msg });
    }
    const token = createSessionToken();
    setSessionCookie(res, token);
    res.json({ authenticated: true, token });
  } catch (err) {
    console.error('[POST /api/chef/setup]', err);
    res.status(500).json({ error: 'تعذر حفظ رمز الإدارة.' });
  }
});

app.post('/api/chef/auth', async (req, res) => {
  try {
    const pinInfo = await isPinConfigured();
    if (!pinInfo.configured) {
      return res.status(409).json({
        error: 'لم يتم إعداد رمز الإدارة بعد.',
        needsSetup: true,
      });
    }

    const pin = String(req.body?.pin || '').trim();
    if (!pin) {
      return res.status(400).json({ error: 'يرجى إدخال رمز الدخول.' });
    }

    const valid = await verifyChefPin(pin);
    if (!valid) {
      return res.status(401).json({ error: 'رمز الدخول غير صحيح.' });
    }

    const token = createSessionToken();
    setSessionCookie(res, token);
    res.json({ authenticated: true, token });
  } catch (err) {
    console.error('[POST /api/chef/auth]', err);
    res.status(500).json({ error: 'حدث خطأ أثناء تسجيل الدخول.' });
  }
});

app.post('/api/chef/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// ========================
// PROTECTED CHEF ROUTES
// ========================

app.get('/api/chef/orders', requireChefAuth, async (_req, res) => {
  try {
    const orders = await getOrders({ includeDeleted: false });
    res.json({ orders });
  } catch (err) {
    console.error('[GET /api/chef/orders]', err);
    res.status(500).json({ error: 'تعذر تحميل الطلبات.' });
  }
});

app.patch('/api/chef/orders/:id', requireChefAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await getOrderById(id);
    if (!existing || existing.isDeletedFromArchive) {
      return res.status(404).json({ error: 'الطلب غير موجود.' });
    }

    const body = req.body || {};
    const patch = {};

    if (body.status !== undefined) {
      const nextStatus = String(body.status);
      if (!['pending', 'in_progress', 'finished', 'rejected'].includes(nextStatus)) {
        return res.status(400).json({ error: 'حالة الطلب غير صالحة.' });
      }

      if (nextStatus === 'rejected') {
        const reason = String(body.rejectionReason || '').trim();
        if (!reason) {
          return res.status(400).json({ error: 'يرجى كتابة سبب الرفض.' });
        }
        patch.status = 'rejected';
        patch.rejectionReason = reason.slice(0, 500);
        patch.isPaid = false;
      } else if (nextStatus === 'finished') {
        patch.status = 'finished';
        patch.isPaid = true;
        patch.finishedAt = existing.finishedAt || new Date().toISOString();
      } else {
        patch.status = nextStatus;
      }
    }

    if (body.isArchived !== undefined) {
      patch.isArchived = Boolean(body.isArchived);
    }

    const updated = await updateOrder(id, patch);
    res.json({ order: updated });
  } catch (err) {
    console.error('[PATCH /api/chef/orders/:id]', err);
    res.status(500).json({ error: 'تعذر تحديث حالة الطلب.' });
  }
});

app.delete('/api/chef/orders/:id', requireChefAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await getOrderById(id);
    if (!existing || !existing.isArchived) {
      return res.status(404).json({ error: 'الطلب المؤرشف غير موجود.' });
    }
    await softDeleteArchivedOrders([id]);
    res.json({ ok: true, deletedIds: [id] });
  } catch (err) {
    console.error('[DELETE /api/chef/orders/:id]', err);
    res.status(500).json({ error: 'تعذر حذف الطلب.' });
  }
});

app.post('/api/chef/orders/bulk-delete', requireChefAuth, async (req, res) => {
  try {
    const { ids, clearAllArchive } = req.body || {};
    const allOrders = await getOrders({ includeDeleted: false });
    const archivedOrders = allOrders.filter((o) => o.isArchived);

    let targetIds = [];
    if (clearAllArchive) {
      targetIds = archivedOrders.map((o) => o.id);
    } else if (Array.isArray(ids)) {
      const archivedSet = new Set(archivedOrders.map((o) => o.id));
      targetIds = ids.map(String).filter((id) => archivedSet.has(id));
    }

    const deletedIds = await softDeleteArchivedOrders(targetIds);
    res.json({ ok: true, deletedIds });
  } catch (err) {
    console.error('[POST /api/chef/orders/bulk-delete]', err);
    res.status(500).json({ error: 'تعذر تنفيذ الحذف الجماعي.' });
  }
});

app.get('/api/chef/analytics', requireChefAuth, async (req, res) => {
  try {
    const period = String(req.query.period || '30d');
    const settings = await getSettings();
    const allOrders = await getOrders({ includeDeleted: false });

    const now = Date.now();
    let periodStartMs = 0;
    if (period === 'today') {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      periodStartMs = d.getTime();
    } else if (period === '7d') {
      periodStartMs = now - 7 * 24 * 60 * 60 * 1000;
    } else {
      periodStartMs = now - 30 * 24 * 60 * 60 * 1000;
    }

    const resetMs = settings.analyticsResetAt
      ? new Date(settings.analyticsResetAt).getTime()
      : 0;
    const cutoffMs = Math.max(periodStartMs, resetMs);

    const finishedOrders = allOrders.filter((o) => {
      if (o.status !== 'finished') return false;
      const refTime = new Date(o.finishedAt || o.updatedAt || o.createdAt).getTime();
      return refTime >= cutoffMs;
    });

    let totalSalesRevenue = 0;
    let totalNetProfit = 0;
    let totalItemsSold = 0;
    const soldProductsLog = [];

    for (const order of finishedOrders) {
      totalSalesRevenue += Number(order.total) || 0;
      const saleTime = order.finishedAt || order.updatedAt || order.createdAt;
      for (const item of order.items || []) {
        const qty = Number(item.quantity) || 0;
        const unitPrice = Number(item.unitPrice) || 0;
        const lineTotal = Number(item.lineTotal) || unitPrice * qty;
        const unitProfit = Number(item.unitProfitSnapshot ?? unitPrice);
        const totalProductProfit = unitProfit * qty;

        totalItemsSold += qty;
        totalNetProfit += totalProductProfit;

        soldProductsLog.push({
          orderId: order.id,
          orderCode: order.orderCode,
          productName: item.productName,
          category: item.category,
          quantity: qty,
          unitPrice,
          lineTotal,
          unitProfit,
          totalProductProfit,
          saleTime,
        });
      }
    }

    const profitMargin =
      totalSalesRevenue > 0
        ? Number(((totalNetProfit / totalSalesRevenue) * 100).toFixed(1))
        : 0;

    res.json({
      period,
      analyticsResetAt: settings.analyticsResetAt,
      kpis: {
        totalSalesRevenue,
        totalNetProfit,
        profitMargin,
        completedOrdersCount: finishedOrders.length,
        totalItemsSold,
      },
      completedOrders: finishedOrders,
      soldProductsLog,
    });
  } catch (err) {
    console.error('[GET /api/chef/analytics]', err);
    res.status(500).json({ error: 'تعذر احتساب التحليلات.' });
  }
});

app.post('/api/chef/sales-profits/reset', requireChefAuth, async (_req, res) => {
  try {
    const updated = await updateSettings({
      analyticsResetAt: new Date().toISOString(),
    });
    res.json({ ok: true, analyticsResetAt: updated.analyticsResetAt });
  } catch (err) {
    console.error('[POST /api/chef/sales-profits/reset]', err);
    res.status(500).json({ error: 'تعذر إعادة ضبط فترة التحليلات.' });
  }
});

app.put('/api/chef/settings', requireChefAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const patch = {};

    if (body.isOpen !== undefined) patch.isOpen = Boolean(body.isOpen);
    if (body.openTime !== undefined) patch.openTime = String(body.openTime).slice(0, 30);
    if (body.closeTime !== undefined) patch.closeTime = String(body.closeTime).slice(0, 30);
    if (body.customNote !== undefined) patch.customNote = String(body.customNote).slice(0, 500);
    if (body.homeDeliveryFee !== undefined) {
      const fee = Number(body.homeDeliveryFee);
      if (!Number.isFinite(fee) || fee < 0 || fee > 50000) {
        return res.status(400).json({ error: 'قيمة رسوم التوصيل غير صالحة.' });
      }
      patch.homeDeliveryFee = fee;
    }

    const updated = await updateSettings(patch);
    res.json({
      settings: {
        isOpen: Boolean(updated.isOpen),
        openTime: updated.openTime,
        closeTime: updated.closeTime,
        customNote: updated.customNote,
        homeDeliveryFee: Number(updated.homeDeliveryFee) || 0,
        analyticsResetAt: updated.analyticsResetAt,
        updatedAt: updated.updatedAt,
      },
    });
  } catch (err) {
    console.error('[PUT /api/chef/settings]', err);
    res.status(500).json({ error: 'تعذر حفظ إعدادات المتجر.' });
  }
});

app.get('/api/chef/catalog', requireChefAuth, async (req, res) => {
  try {
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    const catalog = await getCatalog({ fresh });
    res.json({
      products: catalog.products,
      categories: catalog.categories,
      fetchedAt: catalog.fetchedAt,
    });
  } catch (err) {
    console.error('[GET /api/chef/catalog]', err);
    res.status(500).json({ error: 'تعذر مزامنة الكتالوج.' });
  }
});

// ========================
// STATIC & PAGE ROUTES
// ========================

app.use(express.static(PUBLIC_DIR, { index: false }));

app.get(['/chef', '/chef/*'], (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'chef.html'));
});

// Root and shareable product slug routes (e.g. /Tuxedo, /Z-020)
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  if (req.path.includes('.')) return res.status(404).end();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// JSON error fallback (e.g. PayloadTooLargeError)
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'حجم البيانات المرسلة كبير جداً.' });
  }
  console.error('[Server Error]', err);
  res.status(500).json({ error: 'حدث خطأ داخلي في الخادم.' });
});

async function start() {
  await initDatabase();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NOAH server listening on http://0.0.0.0:${PORT}`);
  });
}

start();
