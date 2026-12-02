const DEFAULT_SHEET_ID = '1zYbxoUDpJUicpRLQ277ix9344-jfdG-dckBsKs4mx_4';
const CACHE_TTL_MS = 15 * 1000;

let catalogCache = {
  data: null,
  fetchedAt: 0,
};

/**
 * RFC-4180 compliant CSV parser supporting quoted fields, embedded commas,
 * escaped quotes (""), and CRLF / LF line endings.
 */
export function parseRfc4180Csv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const cleanText = String(text || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell !== ''));
}

/**
 * Extract raw URL from plain URL or spreadsheet formulas such as =IMAGE("https://...")
 */
export function extractImageUrl(rawValue) {
  if (!rawValue) return '';
  const trimmed = String(rawValue).trim();
  if (!trimmed) return '';

  // Match =IMAGE("url") or =IMAGE('url') or =HYPERLINK("url", ...)
  const formulaMatch = trimmed.match(/^=\s*(?:IMAGE|HYPERLINK)\s*\(\s*["']([^"']+)["']/i);
  if (formulaMatch && formulaMatch[1]) {
    return validateHttpUrl(formulaMatch[1]);
  }

  // Reject other formulas
  if (trimmed.startsWith('=')) {
    const anyUrl = trimmed.match(/https?:\/\/[^\s"',)]+/i);
    return anyUrl ? validateHttpUrl(anyUrl[0]) : '';
  }

  return validateHttpUrl(trimmed);
}

function validateHttpUrl(url) {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function parseMultipleUrls(cellValue) {
  if (!cellValue) return [];
  const raw = String(cellValue).trim();
  if (!raw) return [];

  // Handle formulas directly first
  if (/^=\s*(?:IMAGE|HYPERLINK)\s*\(/i.test(raw)) {
    const u = extractImageUrl(raw);
    return u ? [u] : [];
  }

  return raw
    .split(/[\n,;|\s]+/)
    .map((part) => extractImageUrl(part))
    .filter(Boolean);
}

function parseNumber(val) {
  if (val === undefined || val === null || val === '') return null;
  const cleaned = String(val).replace(/[^\d.-]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function generateProductSlug(name, fallbackId, usedSlugs) {
  // Keep only Latin letters, digits, hyphens, and underscores
  let base = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  if (!base) {
    base = String(fallbackId || 'item')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .replace(/^[-_]+|[-_]+$/g, '') || 'item';
  }

  let candidate = base;
  let counter = 2;
  while (usedSlugs.has(candidate.toLowerCase())) {
    candidate = `${base}-${counter}`;
    counter++;
  }
  usedSlugs.add(candidate.toLowerCase());
  return candidate;
}

async function discoverTabs(sheetId) {
  const fallbackTabs = [{ name: 'Suits', gid: '0' }];
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/htmlview`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return fallbackTabs;
    const html = await res.text();

    const tabs = [];
    const seenGids = new Set();
    const regex = /items\.push\(\s*\{\s*name:\s*"([^"]+)"[^}]*gid:\s*"(\d+)"/g;
    let match;
    while ((match = regex.exec(html)) !== null) {
      const name = match[1].trim();
      const gid = match[2].trim();
      if (name && gid && !seenGids.has(gid)) {
        seenGids.add(gid);
        tabs.push({ name, gid });
      }
    }

    return tabs.length > 0 ? tabs : fallbackTabs;
  } catch (err) {
    console.warn('[Sheets] Tab discovery fallback:', err.message);
    return fallbackTabs;
  }
}

async function fetchTabProducts(sheetId, tab, usedSlugs, globalIndexRef) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(tab.gid)}`;
  const res = await fetch(url, { signal: controller.signal });
  clearTimeout(timer);

  if (!res.ok) {
    throw new Error(`Failed to fetch tab "${tab.name}" (${res.status})`);
  }

  const csvText = await res.text();
  const rows = parseRfc4180Csv(csvText);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const idx = {
    name: headers.indexOf('product name'),
    price: headers.indexOf('price'),
    cost: headers.indexOf('cost'),
    profit: headers.indexOf('profit'),
    description: headers.indexOf('description'),
    primaryImage: headers.indexOf('primary image'),
    prev: headers.indexOf('prev'),
    extraImages: headers.indexOf('extra images'),
  };

  // Fallback positional indices if exact headers match standard layout
  if (idx.name === -1) idx.name = 0;
  if (idx.price === -1) idx.price = 1;
  if (idx.cost === -1) idx.cost = 2;
  if (idx.profit === -1) idx.profit = 3;
  if (idx.description === -1) idx.description = 4;
  if (idx.primaryImage === -1) idx.primaryImage = 5;
  if (idx.prev === -1) idx.prev = 6;
  if (idx.extraImages === -1) idx.extraImages = 7;

  const products = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const name = (cells[idx.name] || '').trim();
    const priceVal = parseNumber(cells[idx.price]);
    if (!name || priceVal === null) continue;

    const costVal = parseNumber(cells[idx.cost]);
    let profitVal = parseNumber(cells[idx.profit]);
    if (profitVal === null && costVal !== null) {
      profitVal = Math.max(0, priceVal - costVal);
    }
    if (profitVal === null) {
      profitVal = priceVal;
    }

    const description = (cells[idx.description] || '').trim();
    const primaryImage = extractImageUrl(cells[idx.primaryImage]);

    const extraImagesSet = new Set();
    if (idx.extraImages >= 0) {
      for (let c = idx.extraImages; c < cells.length; c++) {
        if (c === idx.prev) continue; // Ignore Prev column completely
        for (const u of parseMultipleUrls(cells[c])) {
          if (u !== primaryImage) {
            extraImagesSet.add(u);
          }
        }
      }
    }

    globalIndexRef.count += 1;
    const id = `noah-${tab.gid}-${r}`;
    const slug = generateProductSlug(name, id, usedSlugs);

    const images = [];
    if (primaryImage) images.push(primaryImage);
    for (const extra of extraImagesSet) images.push(extra);

    products.push({
      id,
      slug,
      name,
      category: tab.name,
      categoryGid: tab.gid,
      price: priceVal,
      cost: costVal ?? 0,
      profit: profitVal,
      description,
      primaryImage,
      extraImages: Array.from(extraImagesSet),
      images,
    });
  }

  return products;
}

export async function getCatalog({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && catalogCache.data && now - catalogCache.fetchedAt < CACHE_TTL_MS) {
    return catalogCache.data;
  }

  const sheetId = (process.env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
  const tabs = await discoverTabs(sheetId);

  const usedSlugs = new Set();
  const globalIndexRef = { count: 0 };
  const allProducts = [];
  const categories = [];

  for (const tab of tabs) {
    try {
      const tabProducts = await fetchTabProducts(sheetId, tab, usedSlugs, globalIndexRef);
      categories.push(tab.name);
      allProducts.push(...tabProducts);
    } catch (err) {
      console.error(`[Sheets] Error fetching tab ${tab.name}:`, err.message);
    }
  }

  const result = {
    products: allProducts,
    categories,
    fetchedAt: new Date().toISOString(),
  };

  catalogCache = {
    data: result,
    fetchedAt: now,
  };

  return result;
}

export function sanitizeProductForPublic(product) {
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    category: product.category,
    price: product.price,
    description: product.description,
    primaryImage: product.primaryImage,
    extraImages: product.extraImages,
    images: product.images,
  };
}
