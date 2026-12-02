-- Supabase SQL Schema for NOAH - Premium Men Suits
-- Run this in your Supabase SQL Editor if provisioning a fresh Supabase database.

CREATE TABLE IF NOT EXISTS noah_orders (
  id TEXT PRIMARY KEY,
  order_code TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  notes TEXT DEFAULT '',
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC NOT NULL DEFAULT 0,
  delivery_fee NUMERIC NOT NULL DEFAULT 0,
  total NUMERIC NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL,
  payment_method_label TEXT NOT NULL,
  sender_wallet_phone TEXT DEFAULT '',
  receipt_image TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  rejection_reason TEXT DEFAULT '',
  is_paid BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  is_deleted_from_archive BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_noah_orders_created_at ON noah_orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_noah_orders_status ON noah_orders (status);

CREATE TABLE IF NOT EXISTS noah_store_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  is_open BOOLEAN NOT NULL DEFAULT TRUE,
  open_time TEXT NOT NULL DEFAULT '10:00',
  close_time TEXT NOT NULL DEFAULT '23:00',
  custom_note TEXT DEFAULT '',
  home_delivery_fee NUMERIC NOT NULL DEFAULT 80,
  analytics_reset_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO noah_store_settings (id, is_open, open_time, close_time, custom_note, home_delivery_fee)
VALUES (1, TRUE, '10:00', '23:00', '', 80)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS noah_admin_config (
  id INTEGER PRIMARY KEY DEFAULT 1,
  pin_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
