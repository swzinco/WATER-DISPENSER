-- Up Migration

-- One row per machine. Online state comes from the machine's retained MQTT status message.
CREATE TABLE devices (
  id            text PRIMARY KEY,
  name          text NOT NULL DEFAULT '',
  online        boolean NOT NULL DEFAULT false,
  state         text,
  last_status   jsonb,
  last_seen_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per paid (or, for the app, about-to-be-paid) dispense.
-- Lifecycle: see ARCHITECTURE.md section 4 and src/orders/status.ts.
CREATE TABLE orders (
  id                  text PRIMARY KEY,
  device_id           text NOT NULL REFERENCES devices(id),
  source              text NOT NULL CHECK (source IN ('qr', 'app')),
  ml                  integer NOT NULL CHECK (ml IN (250, 500, 1000)),
  amount_paise        integer NOT NULL CHECK (amount_paise > 0),
  status              text NOT NULL CHECK (status IN (
                        'CREATED', 'PAID', 'SENT', 'DISPENSING', 'DONE', 'PARTIAL',
                        'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED', 'EXPIRED')),
  rzp_order_id        text UNIQUE,
  payment_id          text UNIQUE,
  dispensed_ml        integer,
  fail_reason         text,
  refund_id           text,
  refund_amount_paise integer,
  refund_attempts     integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  paid_at             timestamptz,
  sent_at             timestamptz,
  expires_at          timestamptz,
  acked_at            timestamptz,
  finished_at         timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX orders_device_status_idx ON orders (device_id, status);
CREATE INDEX orders_created_idx ON orders (created_at DESC);

-- Audit trail: every state change and every device message about an order.
CREATE TABLE order_events (
  id        bigserial PRIMARY KEY,
  order_id  text NOT NULL REFERENCES orders(id),
  kind      text NOT NULL,
  detail    jsonb,
  at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_events_order_idx ON order_events (order_id, at);

-- Razorpay webhook deliveries already handled (Razorpay retries; each event id is processed once).
CREATE TABLE webhook_events (
  id           text PRIMARY KEY,
  event        text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);

-- Down Migration

DROP TABLE webhook_events;
DROP TABLE order_events;
DROP TABLE orders;
DROP TABLE devices;
