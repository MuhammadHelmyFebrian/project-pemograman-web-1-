const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const bcrypt = require("bcryptjs");
const cors = require("cors");
const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");

const requiredEnv = ["MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE", "JWT_SECRET"];
const missingEnv = requiredEnv.filter(name => !process.env[name]);
if (missingEnv.length) {
  throw new Error(
    `Missing required environment variables in ${path.join(__dirname, ".env")}: ${missingEnv.join(", ")}. ` +
    "Copy .env.example to .env and configure the MySQL credentials and JWT_SECRET."
  );
}
if (process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET.includes("replace-this")) {
  throw new Error("JWT_SECRET must contain at least 32 characters.");
}
if (process.env.SEED_KEY && (process.env.SEED_KEY.length < 32 || process.env.SEED_KEY.includes("replace-this"))) {
  throw new Error("SEED_KEY must contain at least 32 characters when configured.");
}

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST,
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD || "",
  database: process.env.MYSQL_DATABASE,
  waitForConnections: true,
  connectionLimit: 10,
  charset: "utf8mb4"
});

const app = express();
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN }));
}
app.use(express.json({ limit: "1mb" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (req, res) => sendError(res, 429, "Terlalu banyak percobaan masuk atau daftar. Coba lagi 15 menit kemudian.")
});
const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (req, res) => sendError(res, 429, "Batas laporan tercapai. Coba lagi satu jam kemudian.")
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

async function rollbackTransaction(connection) {
  try {
    await connection.rollback();
  } catch (error) {
    console.error("Database transaction rollback failed:", error.message);
  }
}

function imageUrl(value, fallback = "") {
  const image = typeof value === "string" ? value.trim() : "";
  if (!image) return fallback;
  try {
    const url = new URL(image);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {}
  throw new Error("URL gambar harus menggunakan HTTP atau HTTPS.");
}

function validateAccount(req, res, next) {
  const body = req.body || {};
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return sendError(res, 400, "Alamat email tidak valid.");
  }
  if (password.length < 8 || password.length > 128) {
    return sendError(res, 400, "Password harus berisi 8 hingga 128 karakter.");
  }
  req.accountInput = { email, password };
  next();
}

async function authenticate(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return sendError(res, 401, "Silakan masuk untuk melanjutkan.");

  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    const [rows] = await pool.execute(
      "SELECT id, email, name, title, `role` FROM accounts WHERE id = ?",
      [claims.sub]
    );
    if (!rows.length) return sendError(res, 401, "Akun tidak ditemukan.");
    req.user = rows[0];
    next();
  } catch (error) {
    if (error.name === "JsonWebTokenError" || error.name === "TokenExpiredError") {
      return sendError(res, 401, "Sesi tidak valid atau sudah berakhir. Silakan masuk kembali.");
    }
    next(error);
  }
}

function requireAdmin(req, res, next) {
  if (req.user.role !== "admin") return sendError(res, 403, "Hanya admin yang dapat memoderasi konten.");
  next();
}

function optionalAuthenticate(req, res, next) {
  if (!req.get("authorization")) return next();
  return authenticate(req, res, next);
}

function normalizeForDuplicate(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function recipeFingerprint(data) {
  const ingredients = data.ingredients
    .map(ingredient => normalizeForDuplicate(ingredient.item))
    .filter(Boolean)
    .sort();
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([
      normalizeForDuplicate(data.title),
      normalizeForDuplicate(data.country),
      ingredients
    ]))
    .digest("hex");
}

async function findDuplicate(data, fingerprint, excludeId = "", connection = pool) {
  await connection.execute(
    "INSERT INTO countries (name, flag) VALUES (?, ?) ON DUPLICATE KEY UPDATE flag = VALUES(flag)",
    [data.country, data.flag]
  );
  const params = [fingerprint, data.country, data.title];
  let excludeSql = "";
  if (excludeId) {
    excludeSql = " AND r.id <> ?";
    params.push(excludeId);
  }
  const [rows] = await connection.execute(
    `SELECT r.id, r.title, r.status
      FROM recipes r
      JOIN countries c ON c.id = r.country_id
      WHERE r.is_deleted = 0 AND r.status IN ('pending', 'approved')
        AND (r.fingerprint = ? OR (LOWER(c.name) = LOWER(?) AND LOWER(r.title) = LOWER(?)))${excludeSql}
      LIMIT 1 FOR UPDATE`,
    params
  );
  return rows[0] || null;
}

async function recordRecipeHistory(connection, recipeId, accountId, action, beforeData, afterData) {
  await connection.execute(
    "INSERT INTO recipe_history (recipe_id, changed_by, action, before_data, after_data) VALUES (?, ?, ?, ?, ?)",
    [recipeId, accountId, action, beforeData ? JSON.stringify(beforeData) : null,
      afterData ? JSON.stringify(afterData) : null]
  );
}

function recipeInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Data resep tidak valid.");
  }
  const text = value => typeof value === "string" ? value.trim() : "";
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  };
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients : [];
  const steps = Array.isArray(body.steps) ? body.steps : [];
  const validIngredients = ingredients.filter(item => item && typeof item === "object" && !Array.isArray(item)).map(item => ({
    amount: item.amount !== "" && item.amount !== null && Number.isFinite(Number(item.amount)) ? Number(item.amount) : null,
    unit: text(item.unit).slice(0, 40),
    item: text(item.item).slice(0, 500)
  })).filter(item => item.item);
  const category = text(body.category);
  const country = text(body.country);
  const title = text(body.title);

  if (!title || title.length > 180) throw new Error("Judul resep wajib diisi (maksimal 180 karakter).");
  if (!country || country.length > 100) throw new Error("Negara asal resep wajib diisi.");
  if (!category || category.length > 80) throw new Error("Kategori resep wajib diisi.");
  if (validIngredients.length < 1 || ingredients.length > 100) throw new Error("Resep harus memiliki 1 hingga 100 bahan yang valid.");
  const validSteps = steps.filter(step => step && typeof step === "object" && !Array.isArray(step));
  if (validSteps.length < 1 || steps.length > 50) throw new Error("Resep harus memiliki 1 hingga 50 langkah yang valid.");

  return {
    title,
    country,
    flag: text(body.flag).slice(0, 16) || "🌍",
    category,
    type: category.toLowerCase() === "minuman" ? "Minuman" : "Makanan",
    difficulty: text(body.difficulty).slice(0, 30) || "Sedang",
    time: number(body.time, 30, 1, 1440),
    servings: number(body.servings, 2, 1, 1000),
    calories: number(body.calories, 0, 0, 10000),
    rating: number(body.rating, 5, 0, 5),
    image: imageUrl(text(body.image), "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=1000&q=80").slice(0, 2000),
    description: text(body.description).slice(0, 5000),
    nutrition: body.nutrition && typeof body.nutrition === "object" ? body.nutrition : {},
    ingredients: validIngredients.map((item, index) => ({
      amount: item.amount,
      unit: item.unit,
      item: item.item,
      sortOrder: index
    })).filter(item => item.item),
    steps: validSteps.map((step, index) => ({
      stepNumber: index + 1,
      title: text(step.title).slice(0, 180) || `Langkah ${index + 1}`,
      instruction: text(step.instruction).slice(0, 5000),
      image: imageUrl(step.image).slice(0, 2000),
      durationMinutes: number(step.durationMinutes, 5, 0, 1440),
      proTip: text(step.proTip).slice(0, 2000)
    }))
  };
}

async function insertRecipeDetails(connection, recipeId, data) {
  for (const [index, ingredient] of data.ingredients.entries()) {
    await connection.execute(
      "INSERT INTO ingredients (recipe_id, amount, unit, item, sort_order) VALUES (?, ?, ?, ?, ?)",
      [recipeId, ingredient.amount, ingredient.unit, ingredient.item, index]
    );
  }
  for (const [index, step] of data.steps.entries()) {
    await connection.execute(
      "INSERT INTO recipe_steps (recipe_id, step_number, title, instruction, image, duration_minutes, pro_tip) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [recipeId, index + 1, step.title, step.instruction, step.image, step.durationMinutes, step.proTip || null]
    );
  }
}

async function saveRecipe(connection, recipeId, ownerId, data, options = {}) {
  const status = options.status || "pending";
  const fingerprint = options.fingerprint || null;
  await connection.execute(
    "INSERT INTO countries (name, flag) VALUES (?, ?) ON DUPLICATE KEY UPDATE flag = VALUES(flag)",
    [data.country, data.flag]
  );
  const [[country]] = await connection.execute("SELECT id FROM countries WHERE name = ?", [data.country]);
  await connection.execute(
    "INSERT INTO categories (name, type) VALUES (?, ?) ON DUPLICATE KEY UPDATE type = VALUES(type)",
    [data.category, data.type]
  );
  const [[category]] = await connection.execute("SELECT id FROM categories WHERE name = ?", [data.category]);

  if (options.update) {
    await connection.execute("DELETE FROM ingredients WHERE recipe_id = ?", [recipeId]);
    await connection.execute("DELETE FROM recipe_steps WHERE recipe_id = ?", [recipeId]);
    await connection.execute(
      `UPDATE recipes SET country_id = ?, category_id = ?, title = ?, difficulty = ?, time_minutes = ?,
        servings = ?, calories = ?, rating = ?, image = ?, description = ?, nutrition = ?, status = ?, fingerprint = ?, moderation_note = NULL
        WHERE id = ? AND owner_id = ?`,
      [country.id, category.id, data.title, data.difficulty, data.time, data.servings, data.calories,
        data.rating, data.image, data.description, JSON.stringify(data.nutrition), status, fingerprint, recipeId, ownerId]
    );
  } else {
    await connection.execute(
      `INSERT INTO recipes
        (id, owner_id, country_id, category_id, title, difficulty, time_minutes, servings, calories, rating, image, description, nutrition, status, fingerprint)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [recipeId, ownerId, country.id, category.id, data.title, data.difficulty, data.time, data.servings,
        data.calories, data.rating, data.image, data.description, JSON.stringify(data.nutrition), status, fingerprint]
    );
  }
  await insertRecipeDetails(connection, recipeId, data);
}

async function listRecipes({ ownerId = null, adminStatus = "", connection = pool } = {}) {
  let visibility = "WHERE r.is_deleted = 0 AND r.status = 'approved'";
  const params = [];
  if (adminStatus) {
    visibility = "WHERE r.is_deleted = 0 AND r.status = ?";
    params.push(adminStatus);
  } else if (ownerId) {
    visibility = "WHERE r.is_deleted = 0 AND (r.status = 'approved' OR r.owner_id = ?)";
    params.push(ownerId);
  }
  const [rows] = await connection.query(
    `SELECT r.id, r.title, r.difficulty, r.time_minutes AS time, r.servings, r.calories, r.rating,
      r.image, r.description, r.nutrition, c.name AS country, c.flag, g.name AS category,
      r.status, r.moderation_note AS moderationNote, a.email AS ownerEmail, a.name AS ownerName
      FROM recipes r
      JOIN countries c ON c.id = r.country_id
      JOIN categories g ON g.id = r.category_id
      LEFT JOIN accounts a ON a.id = r.owner_id
      ${visibility}
      ORDER BY r.created_at DESC`,
    params
  );
  if (!rows.length) return [];

  const ids = rows.map(row => row.id);
  const placeholders = ids.map(() => "?").join(",");
  const [ingredients] = await connection.query(
    `SELECT recipe_id, amount, unit, item FROM ingredients WHERE recipe_id IN (${placeholders}) ORDER BY recipe_id, sort_order`,
    ids
  );
  const [steps] = await connection.query(
    `SELECT recipe_id, step_number AS stepNumber, title, instruction, image,
      duration_minutes AS durationMinutes, pro_tip AS proTip
      FROM recipe_steps WHERE recipe_id IN (${placeholders}) ORDER BY recipe_id, step_number`,
    ids
  );
  const byRecipe = new Map(rows.map(row => [row.id, {
    ...row,
    nutrition: typeof row.nutrition === "string" ? JSON.parse(row.nutrition) : (row.nutrition || {}),
    ingredients: [],
    steps: []
  }]));
  ingredients.forEach(item => byRecipe.get(item.recipe_id).ingredients.push({
    amount: item.amount === null ? "" : Number(item.amount),
    unit: item.unit,
    item: item.item
  }));
  steps.forEach(step => {
    const recipe = byRecipe.get(step.recipe_id);
    recipe.steps.push({
      stepNumber: step.stepNumber,
      title: step.title,
      instruction: step.instruction,
      image: step.image,
      durationMinutes: step.durationMinutes,
      proTip: step.proTip || ""
    });
  });
  return Array.from(byRecipe.values());
}

function recipeResponse(id, data, owner, status = "pending") {
  return {
    id,
    status,
    moderationNote: "",
    title: data.title,
    country: data.country,
    flag: data.flag,
    category: data.category,
    difficulty: data.difficulty,
    time: data.time,
    servings: data.servings,
    calories: data.calories,
    rating: data.rating,
    image: data.image,
    description: data.description,
    nutrition: data.nutrition,
    ingredients: data.ingredients.map(({ amount, unit, item }) => ({ amount: amount ?? "", unit, item })),
    steps: data.steps.map(({ stepNumber, title, instruction, image, durationMinutes, proTip }) => ({
      stepNumber, title, instruction, image, durationMinutes, proTip
    })),
    ownerEmail: owner.email,
    ownerName: owner.name
  };
}

app.get("/api/health", async (req, res, next) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", database: "connected" });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/register", authLimiter, validateAccount, async (req, res, next) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name || name.length > 60) return sendError(res, 400, "Nama harus diisi (maksimal 60 karakter).");
  try {
    const passwordHash = await bcrypt.hash(req.accountInput.password, 12);
    const [result] = await pool.execute(
      "INSERT INTO accounts (email, password_hash, name, title) VALUES (?, ?, ?, ?)",
      [req.accountInput.email, passwordHash, name, "Eksplorator Kuliner Dunia"]
    );
    const user = { id: result.insertId, email: req.accountInput.email, name, title: "Eksplorator Kuliner Dunia", role: "user" };
    const token = jwt.sign({ sub: String(user.id) }, process.env.JWT_SECRET, { expiresIn: "7d" });
    res.status(201).json({ token, user });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return sendError(res, 409, "Email sudah terdaftar. Silakan masuk.");
    next(error);
  }
});

app.post("/api/auth/login", authLimiter, validateAccount, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      "SELECT id, email, name, title, `role`, password_hash FROM accounts WHERE email = ?",
      [req.accountInput.email]
    );
    if (!rows.length || !(await bcrypt.compare(req.accountInput.password, rows[0].password_hash))) {
      return sendError(res, 401, "Email atau password salah.");
    }
    const user = { id: rows[0].id, email: rows[0].email, name: rows[0].name, title: rows[0].title, role: rows[0].role };
    const token = jwt.sign({ sub: String(user.id) }, process.env.JWT_SECRET, { expiresIn: "7d" });
    res.json({ token, user });
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/me", authenticate, (req, res) => {
  res.json({ user: req.user });
});

app.put("/api/auth/profile", authenticate, async (req, res, next) => {
  const body = req.body || {};
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!name || name.length > 60 || title.length > 80) {
    return sendError(res, 400, "Nama wajib diisi (maksimal 60 karakter) dan gelar maksimal 80 karakter.");
  }
  try {
    await pool.execute("UPDATE accounts SET name = ?, title = ? WHERE id = ?", [name, title, req.user.id]);
    res.json({ user: { ...req.user, name, title } });
  } catch (error) {
    next(error);
  }
});

app.get("/api/recipes", optionalAuthenticate, async (req, res, next) => {
  try {
    res.json({ recipes: await listRecipes({ ownerId: req.user?.id || null }) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/countries", async (req, res, next) => {
  try {
    const [countries] = await pool.query("SELECT id, name, flag FROM countries ORDER BY name");
    res.json({ countries });
  } catch (error) {
    next(error);
  }
});

app.get("/api/categories", async (req, res, next) => {
  try {
    const [categories] = await pool.query("SELECT id, name, type FROM categories ORDER BY name");
    res.json({ categories });
  } catch (error) {
    next(error);
  }
});

app.post("/api/recipes", authenticate, async (req, res, next) => {
  let data;
  try {
    data = recipeInput(req.body);
  } catch (error) {
    return sendError(res, 400, error.message);
  }
  const fingerprint = recipeFingerprint(data);
  const recipeId = `user-${req.user.id}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const duplicate = await findDuplicate(data, fingerprint, "", connection);
    if (duplicate) {
      await rollbackTransaction(connection);
      return sendError(res, 409, `Resep mirip dengan "${duplicate.title}" (${duplicate.status}).`);
    }
    await saveRecipe(connection, recipeId, req.user.id, data, { status: "pending", fingerprint });
    const savedRecipe = recipeResponse(recipeId, data, req.user, "pending");
    await recordRecipeHistory(connection, recipeId, req.user.id, "created", null, savedRecipe);
    await connection.commit();
    res.status(201).json({ recipe: savedRecipe });
  } catch (error) {
    if (connection) await rollbackTransaction(connection);
    if (error.code === "ER_DUP_ENTRY") return sendError(res, 409, "Resep duplikat tidak dapat disimpan.");
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

app.put("/api/recipes/:id", authenticate, async (req, res, next) => {
  let data;
  try {
    data = recipeInput(req.body);
  } catch (error) {
    return sendError(res, 400, error.message);
  }
  const fingerprint = recipeFingerprint(data);
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const duplicate = await findDuplicate(data, fingerprint, req.params.id, connection);
    if (duplicate) {
      await rollbackTransaction(connection);
      return sendError(res, 409, `Resep mirip dengan "${duplicate.title}" (${duplicate.status}).`);
    }
    const [rows] = await connection.execute(
      "SELECT id, status FROM recipes WHERE id = ? AND owner_id = ? AND is_deleted = 0 FOR UPDATE",
      [req.params.id, req.user.id]
    );
    if (!rows.length) {
      await rollbackTransaction(connection);
      return sendError(res, 404, "Resep tidak ditemukan atau bukan milik akun ini.");
    }
    const existing = (await listRecipes({ ownerId: req.user.id, connection }))
      .find(recipe => recipe.id === req.params.id);
    const before = existing || { id: req.params.id, status: rows[0].status };
    await saveRecipe(connection, req.params.id, req.user.id, data, {
      update: true,
      status: "pending",
      fingerprint
    });
    const savedRecipe = recipeResponse(req.params.id, data, req.user, "pending");
    await recordRecipeHistory(connection, req.params.id, req.user.id, "updated", before, savedRecipe);
    await connection.commit();
    res.json({ recipe: savedRecipe });
  } catch (error) {
    if (connection) await rollbackTransaction(connection);
    if (error.code === "ER_DUP_ENTRY") return sendError(res, 409, "Resep duplikat tidak dapat disimpan.");
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

app.post("/api/admin/seed", async (req, res, next) => {
  if (!process.env.SEED_KEY || req.get("x-seed-key") !== process.env.SEED_KEY) {
    return sendError(res, 403, "Seed key tidak valid.");
  }
  if (!Array.isArray(req.body?.recipes) || req.body.recipes.length > 500) {
    return sendError(res, 400, "Daftar resep seed tidak valid.");
  }

  let connection;
  let inserted = 0;
  let skippedDuplicates = 0;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    for (const recipe of req.body.recipes) {
      if (typeof recipe.id !== "string" || !/^rec-[a-z0-9-]+$/i.test(recipe.id)) continue;
      const [existing] = await connection.execute("SELECT id FROM recipes WHERE id = ?", [recipe.id]);
      if (existing.length) continue;
      const data = recipeInput(recipe);
      const fingerprint = recipeFingerprint(data);
      if (await findDuplicate(data, fingerprint, "", connection)) {
        skippedDuplicates++;
        continue;
      }
      await saveRecipe(connection, recipe.id, null, data, { status: "approved", fingerprint });
      await recordRecipeHistory(
        connection,
        recipe.id,
        null,
        "created",
        null,
        recipeResponse(recipe.id, data, { email: "", name: "Seleraku" }, "approved")
      );
      inserted++;
    }
    await connection.commit();
    res.json({ inserted, skippedDuplicates });
  } catch (error) {
    if (connection) await rollbackTransaction(connection);
    if (error.message && !error.code) return sendError(res, 400, error.message);
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

app.post("/api/recipes/:id/reports", authenticate, reportLimiter, async (req, res, next) => {
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.length > 1000) return sendError(res, 400, "Alasan laporan wajib diisi (maksimal 1000 karakter).");
  try {
    const [recipes] = await pool.execute(
      "SELECT id, owner_id FROM recipes WHERE id = ? AND status = 'approved' AND is_deleted = 0",
      [req.params.id]
    );
    if (!recipes.length) return sendError(res, 404, "Resep tidak ditemukan.");
    if (recipes[0].owner_id === req.user.id) return sendError(res, 400, "Anda tidak dapat melaporkan resep sendiri.");
    await pool.execute(
      "INSERT INTO content_reports (recipe_id, reporter_id, reason) VALUES (?, ?, ?)",
      [req.params.id, req.user.id, reason]
    );
    res.status(201).json({ message: "Laporan berhasil dikirim kepada admin." });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return sendError(res, 409, "Anda sudah pernah melaporkan resep ini.");
    next(error);
  }
});

app.get("/api/recipes/:id/history", authenticate, async (req, res, next) => {
  try {
    const [rows] = await pool.execute("SELECT owner_id FROM recipes WHERE id = ?", [req.params.id]);
    if (!rows.length || (req.user.role !== "admin" && rows[0].owner_id !== req.user.id)) {
      return sendError(res, 404, "Riwayat resep tidak ditemukan.");
    }
    const [history] = await pool.execute(
      `SELECT h.id, h.action, h.before_data AS beforeData, h.after_data AS afterData,
        h.created_at AS createdAt, a.name AS changedBy
        FROM recipe_history h LEFT JOIN accounts a ON a.id = h.changed_by
        WHERE h.recipe_id = ? ORDER BY h.created_at DESC, h.id DESC`,
      [req.params.id]
    );
    res.json({ history });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/recipes", authenticate, requireAdmin, async (req, res, next) => {
  const status = typeof req.query.status === "string" ? req.query.status : "pending";
  if (!["pending", "approved", "rejected"].includes(status)) return sendError(res, 400, "Status resep tidak valid.");
  try {
    res.json({ recipes: await listRecipes({ adminStatus: status }) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/recipes/:id/status", authenticate, requireAdmin, async (req, res, next) => {
  const status = req.body?.status;
  const moderationNote = typeof req.body?.moderationNote === "string" ? req.body.moderationNote.trim() : "";
  if (!["approved", "rejected"].includes(status) || moderationNote.length > 1000 || (status === "rejected" && !moderationNote)) {
    return sendError(res, 400, "Status moderasi tidak valid.");
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT status FROM recipes WHERE id = ? AND is_deleted = 0 FOR UPDATE",
      [req.params.id]
    );
    if (!rows.length) {
      await rollbackTransaction(connection);
      return sendError(res, 404, "Resep tidak ditemukan.");
    }
    const before = (await listRecipes({ adminStatus: rows[0].status, connection }))
      .find(recipe => recipe.id === req.params.id);
    if (!before) {
      await rollbackTransaction(connection);
      return sendError(res, 404, "Resep tidak ditemukan.");
    }
    const fingerprint = status === "approved" ? recipeFingerprint(recipeInput(before)) : null;
    if (status === "approved") {
      const duplicate = await findDuplicate(recipeInput(before), fingerprint, req.params.id, connection);
      if (duplicate) {
        await rollbackTransaction(connection);
        return sendError(res, 409, `Resep mirip dengan "${duplicate.title}" (${duplicate.status}).`);
      }
    }
    await connection.execute(
      "UPDATE recipes SET status = ?, fingerprint = ?, moderation_note = ? WHERE id = ?",
      [status, fingerprint, moderationNote || null, req.params.id]
    );
    const after = { ...before, status, moderationNote };
    await recordRecipeHistory(connection, req.params.id, req.user.id, "status_changed", before, after);
    await connection.commit();
    res.json({ recipe: after });
  } catch (error) {
    if (connection) await rollbackTransaction(connection);
    if (error.code === "ER_DUP_ENTRY") return sendError(res, 409, "Resep duplikat tidak dapat disetujui.");
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

app.get("/api/admin/reports", authenticate, requireAdmin, async (req, res, next) => {
  const status = typeof req.query.status === "string" ? req.query.status : "pending";
  if (!["pending", "resolved", "dismissed"].includes(status)) return sendError(res, 400, "Status laporan tidak valid.");
  try {
    const [reports] = await pool.execute(
      `SELECT cr.id, cr.recipe_id AS recipeId, cr.reason, cr.status, cr.admin_note AS adminNote,
        cr.created_at AS createdAt, a.email AS reporterEmail, r.title AS recipeTitle
        FROM content_reports cr
        JOIN accounts a ON a.id = cr.reporter_id
        JOIN recipes r ON r.id = cr.recipe_id
        WHERE cr.status = ? ORDER BY cr.created_at ASC`,
      [status]
    );
    res.json({ reports });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/reports/:id", authenticate, requireAdmin, async (req, res, next) => {
  const status = req.body?.status;
  const adminNote = typeof req.body?.adminNote === "string" ? req.body.adminNote.trim() : "";
  if (!["resolved", "dismissed"].includes(status) || adminNote.length > 1000) {
    return sendError(res, 400, "Status laporan tidak valid.");
  }
  try {
    const [result] = await pool.execute(
      "UPDATE content_reports SET status = ?, admin_note = ?, resolved_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
      [status, adminNote || null, req.params.id]
    );
    if (!result.affectedRows) return sendError(res, 404, "Laporan tidak ditemukan atau sudah ditangani.");
    res.json({ message: "Laporan telah diperbarui." });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/recipes/:id", authenticate, async (req, res, next) => {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT owner_id, status FROM recipes
        WHERE id = ? AND is_deleted = 0 AND (owner_id = ? OR ? = 'admin') FOR UPDATE`,
      [req.params.id, req.user.id, req.user.role]
    );
    if (!rows.length) {
      await rollbackTransaction(connection);
      return sendError(res, 404, "Resep tidak ditemukan atau bukan milik akun ini.");
    }
    const before = (await listRecipes({
      ownerId: req.user.id,
      adminStatus: req.user.role === "admin" ? rows[0].status : "",
      connection
    })).find(recipe => recipe.id === req.params.id);
    await connection.execute(
      "UPDATE recipes SET is_deleted = 1, status = 'rejected', fingerprint = NULL WHERE id = ?",
      [req.params.id]
    );
    await recordRecipeHistory(connection, req.params.id, req.user.id, "deleted", before || null, null);
    await connection.commit();
    res.status(204).end();
  } catch (error) {
    if (connection) await rollbackTransaction(connection);
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "1.html")));

app.use("/api", (req, res) => {
  sendError(res, 404, "Rute API tidak ditemukan.");
});

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
    return sendError(res, 400, "Format JSON tidak valid.");
  }
  if (error.type === "entity.too.large") {
    return sendError(res, 413, "Ukuran data terlalu besar.");
  }
  if (error.code === "ER_NO_SUCH_TABLE" || error.code === "ECONNREFUSED" ||
      error.code === "ECONNRESET" || error.code === "ETIMEDOUT" ||
      error.code === "PROTOCOL_CONNECTION_LOST") {
    return sendError(res, 503, "Database belum siap. Periksa konfigurasi dan jalankan database.sql atau database-migrate.sql.");
  }
  if (error.code === "ER_BAD_DB_ERROR") {
    return sendError(res, 503, "Database tidak ditemukan. Pastikan MYSQL_DATABASE benar dan jalankan database.sql.");
  }
  if (error.code === "ENOTFOUND") {
    return sendError(res, 503, "Host MySQL tidak ditemukan. Periksa MYSQL_HOST pada file .env.");
  }
  if (error.code === "ER_BAD_FIELD_ERROR") {
    return sendError(res, 503, "Struktur database belum diperbarui. Jalankan database-migrate.sql.");
  }
  if (error.code === "ER_ACCESS_DENIED_ERROR") {
    return sendError(res, 503, "Koneksi MySQL ditolak. Periksa pengguna dan password pada file .env.");
  }
  sendError(res, 500, "Terjadi kesalahan pada server.");
});

const port = 3000;
const server = app.listen(port, async () => {
  try {
    await pool.query("SELECT 1");
    console.log(`Seleraku API running at http://localhost:${port}`);
  } catch (error) {
    console.error("API started but MySQL connection failed:", error.message);
  }
});

server.on("error", error => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use. Stop the other server before starting Seleraku.`);
    return;
  }
  console.error("API server failed to start:", error);
});
