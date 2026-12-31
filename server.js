const express = require('express');
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Em container Docker (WORKDIR /app) resolve para /app/data/database.sqlite.
// Localmente resolve para ./data/database.sqlite sem exigir permissão em /app.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'database.sqlite');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    price_type TEXT NOT NULL DEFAULT 'fixed' CHECK(price_type IN ('fixed', 'range')),
    est_min REAL NOT NULL,
    est_max REAL,
    actual_price REAL,
    purchase_date TEXT,
    link TEXT,
    notes TEXT,
    purchased INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function parseOptionalNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

function normalizeText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeUrl(value) {
  const text = normalizeText(value);
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function validateAndBuildPayload(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return { error: 'O campo "name" é obrigatório.' };
  }

  const priceType = body?.price_type === 'range' ? 'range' : 'fixed';

  const estMin = parseOptionalNumber(body?.est_min);
  if (estMin === null || Number.isNaN(estMin) || estMin < 0) {
    return { error: 'O valor estimado (est_min) deve ser um número válido maior ou igual a zero.' };
  }

  let estMax = null;
  if (priceType === 'range') {
    estMax = parseOptionalNumber(body?.est_max);
    if (estMax === null || Number.isNaN(estMax) || estMax < estMin) {
      return { error: 'Para faixa de preço, "est_max" deve ser um número maior ou igual a "est_min".' };
    }
  }

  const purchased = body?.purchased === true || body?.purchased === 1 || body?.purchased === '1' ? 1 : 0;

  let actualPrice = parseOptionalNumber(body?.actual_price);
  if (Number.isNaN(actualPrice) || (actualPrice !== null && actualPrice < 0)) {
    return { error: 'O preço real pago (actual_price) deve ser um número válido maior ou igual a zero.' };
  }

  let purchaseDate = normalizeText(body?.purchase_date);
  if (purchaseDate && !/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) {
    return { error: 'A data da compra (purchase_date) deve estar no formato YYYY-MM-DD.' };
  }

  if (!purchased) {
    actualPrice = null;
    purchaseDate = null;
  }

  const rawLink = normalizeText(body?.link);
  let link = null;
  if (rawLink) {
    link = normalizeUrl(rawLink);
    if (!link) {
      return { error: 'O link deve ser uma URL válida começando com http:// ou https://.' };
    }
  }

  const notes = normalizeText(body?.notes);

  return {
    data: {
      name,
      price_type: priceType,
      est_min: estMin,
      est_max: estMax,
      actual_price: actualPrice,
      purchase_date: purchaseDate,
      link,
      notes,
      purchased
    }
  };
}

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// GET /api/items
app.get('/api/items', (_req, res) => {
  try {
    const items = db.prepare('SELECT * FROM items ORDER BY purchased ASC, id DESC').all();
    res.json(items);
  } catch (err) {
    console.error('Erro ao listar itens:', err);
    res.status(500).json({ error: 'Erro interno ao listar itens.' });
  }
});

// POST /api/items
app.post('/api/items', (req, res) => {
  try {
    const { data, error } = validateAndBuildPayload(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    const stmt = db.prepare(`
      INSERT INTO items (name, price_type, est_min, est_max, actual_price, purchase_date, link, notes, purchased)
      VALUES (@name, @price_type, @est_min, @est_max, @actual_price, @purchase_date, @link, @notes, @purchased)
    `);

    const info = stmt.run(data);
    const created = db.prepare('SELECT * FROM items WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json(created);
  } catch (err) {
    console.error('Erro ao criar item:', err);
    res.status(500).json({ error: 'Erro interno ao criar item.' });
  }
});

// PUT /api/items/:id
app.put('/api/items/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }

    const existing = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Item não encontrado.' });
    }

    const { data, error } = validateAndBuildPayload(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    const stmt = db.prepare(`
      UPDATE items
      SET name = @name,
          price_type = @price_type,
          est_min = @est_min,
          est_max = @est_max,
          actual_price = @actual_price,
          purchase_date = @purchase_date,
          link = @link,
          notes = @notes,
          purchased = @purchased
      WHERE id = @id
    `);

    stmt.run({ ...data, id });
    const updated = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    res.json(updated);
  } catch (err) {
    console.error('Erro ao atualizar item:', err);
    res.status(500).json({ error: 'Erro interno ao atualizar item.' });
  }
});

// DELETE /api/items/:id
app.delete('/api/items/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }

    const result = db.prepare('DELETE FROM items WHERE id = ?').run(id);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Item não encontrado.' });
    }

    res.json({ deleted: true, id });
  } catch (err) {
    console.error('Erro ao excluir item:', err);
    res.status(500).json({ error: 'Erro interno ao excluir item.' });
  }
});

const server = app.listen(PORT, HOST, () => {
  console.log(`Casa List rodando em http://${HOST}:${PORT}`);
  console.log(`Banco SQLite: ${DB_PATH}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
