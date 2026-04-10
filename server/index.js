require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { MongoClient } = require("mongodb");
const { spawn } = require("child_process");
const path = require("path");

const app = express();
app.use(express.json());
app.use(cors());

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const PORT = process.env.PORT || 5000;
const DB_NAME = "olive_oak";
const COLLECTION = "products";
const PREFS_COLLECTION = "user_preferences";

// Absolute path to the Python script (one level up from /server)
const PYTHON_SCRIPT = path.join(__dirname, "..", "prompt_to_tag.py");

// ---------------------------------------------------------------------------
// MongoDB connection
// ---------------------------------------------------------------------------
let db;

async function connectDB() {
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  db = client.db(DB_NAME);
  console.log(`Connected to MongoDB – database: ${DB_NAME}`);
}

// ---------------------------------------------------------------------------
// Fetch user preferences (schemaless – any fields may be absent)
// ---------------------------------------------------------------------------
async function fetchUserPreferences() {
  // Using test_all_values doc so all product fields are covered.
  // Replace { user_id: "test_all_values" } with a real user filter when auth is added.
  const doc = await db.collection(PREFS_COLLECTION).findOne({ user_id: "test_all_values" });
  if (!doc) return null;

  // Strip MongoDB internals and drop null/empty fields before passing to Python
  const clean = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === "_id") continue;
    if (v === null || v === undefined || v === "") continue;
    clean[k] = v;
  }
  return Object.keys(clean).length ? clean : null;
}

// ---------------------------------------------------------------------------
// Spawn Python script and collect JSON output
// ---------------------------------------------------------------------------
const PYTHON_TIMEOUT_MS = 30_000; // 30 s – enough for one Groq call

function extractTagsFromPython(prompt, preferences) {
  return new Promise((resolve, reject) => {
    const args = [PYTHON_SCRIPT, prompt];
    if (preferences) args.push(JSON.stringify(preferences));

    const py = spawn("python", args);

    let stdout = "";
    let stderr = "";

    // Kill the child and reject if Groq takes too long
    const timer = setTimeout(() => {
      py.kill();
      reject(new Error("Tag extraction timed out after 30 s"));
    }, PYTHON_TIMEOUT_MS);

    py.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    py.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

    py.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        return reject(new Error(`Python exited ${code}: ${stderr}`));
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        reject(new Error(`Could not parse Python output: ${stdout}`));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Shared helper: build query from tags and return scored products
// ---------------------------------------------------------------------------
// Higher weight = this field matters more when ranking products.
// price_tier is the most important signal; colour is the least.
const FIELD_WEIGHTS = {
  "category_id":3,
  "attributes.price_tier":      2,
  "attributes.materials":       1.7,
  "source.source_primary_object": 1.7,
  "attributes.color_palette":   1.5,
  "attributes.dominant_colors": 1.5,
  "attributes.mood_feel":       1.3,
  "attributes.aesthetic_style": 1.3,
};

// ---------------------------------------------------------------------------
// Content-based filtering helpers (cosine similarity + MMR diversity)
// ---------------------------------------------------------------------------

// Resolve a dot-path field from a product, supporting both flat and nested storage
function resolveField(product, field) {
  if (product[field] !== undefined) return product[field];
  return field.split(".").reduce((o, k) => (o == null ? undefined : o[k]), product);
}

// Build a per-field vocabulary (sorted unique values) from a product list
function buildVocabulary(products) {
  const vocab = {};
  for (const field of Object.keys(FIELD_WEIGHTS)) {
    const values = new Set();
    for (const p of products) {
      const val = resolveField(p, field);
      if (Array.isArray(val)) val.forEach(v => v != null && values.add(String(v)));
      else if (val != null) values.add(String(val));
    }
    vocab[field] = Array.from(values).sort();
  }
  return vocab;
}

// Convert a product to a weighted one-hot vector
function productToVector(product, vocab) {
  const parts = [];
  for (const [field, weight] of Object.entries(FIELD_WEIGHTS)) {
    const terms = vocab[field];
    if (!terms || terms.length === 0) continue;
    const vec = new Array(terms.length).fill(0);
    const val = resolveField(product, field);
    if (Array.isArray(val)) {
      val.forEach(v => { const i = terms.indexOf(String(v)); if (i >= 0) vec[i] = 1; });
    } else if (val != null) {
      const i = terms.indexOf(String(val));
      if (i >= 0) vec[i] = 1;
    }
    parts.push(...vec.map(v => v * weight));
  }
  return parts;
}

function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return (na === 0 || nb === 0) ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// MMR-style selection: lambda=0.7 balances relevance vs. intra-result diversity
function selectWithDiversity(scored, n, lambda = 0.7) {
  const selected = [];
  const pool = [...scored];
  while (selected.length < n && pool.length > 0) {
    let bestIdx = 0, bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      let maxSim = 0;
      for (const s of selected) maxSim = Math.max(maxSim, cosineSimilarity(pool[i].vec, s.vec));
      const score = lambda * pool[i].sim - (1 - lambda) * maxSim;
      if (score > bestScore) { bestScore = score; bestIdx = i; }
    }
    selected.push(pool[bestIdx]);
    pool.splice(bestIdx, 1);
  }
  return selected;
}

async function fetchScoredProducts(tags, excludeTags = {}) {
  const orConditions = Object.entries(tags).map(([field, values]) => ({
    [field]: { $in: values },
  }));

  // For each negative tag field, explicitly exclude products that carry those values.
  // This is what actually prevents "Modern" sofas from sneaking back in through
  // other $or conditions (e.g. category_id: living-room).
  const excludeConditions = Object.entries(excludeTags).map(([field, values]) => ({
    [field]: { $nin: values },
  }));

  const query =
    excludeConditions.length > 0
      ? { $and: [{ $or: orConditions }, ...excludeConditions] }
      : { $or: orConditions };

  const raw = await db.collection(COLLECTION).find(query).toArray();

  // Deduplicate: prefer the first occurrence of each unique product.
  // Uses name + image_url as the content key to catch duplicate DB entries
  // that have different _id values but are the same product.
  const seen = new Set();
  const candidates = raw.filter((p) => {
    const key =
      (p.name || p.title || p.source?.source_primary_object || "") +
      "|" +
      (p.media?.image_url || p.image || p.image_url || String(p._id));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const scored = candidates.map((product) => {
    const score = orConditions.reduce((acc, condition) => {
      const [field, { $in: values }] = Object.entries(condition)[0];
      const productValue = field.split(".").reduce((o, k) => o?.[k], product);
      const matches = Array.isArray(productValue)
        ? productValue.some((v) => values.includes(v))
        : values.includes(productValue);
      return acc + (matches ? (FIELD_WEIGHTS[field] ?? 1) : 0);
    }, 0);
    return { product, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return { products: scored.slice(0, 20).map((s) => s.product), query };
}

// ---------------------------------------------------------------------------
// POST /api/search
// Body: { "prompt": "string" }
// Response: { tags, query, products }
// ---------------------------------------------------------------------------
app.post("/api/search", async (req, res) => {
  try {
    const { prompt } = req.body ?? {};
    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ error: "prompt is required" });
    }
    const preferences = await fetchUserPreferences();
    const tags = await extractTagsFromPython(prompt.trim(), preferences);
    if (Object.keys(tags).length === 0) {
      return res.json({ tags, query: {}, products: [] });
    }
    const { products, query } = await fetchScoredProducts(tags);
    res.json({ tags, query, products });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /api/search/refine
// Body: { "tags": { field: [values] } }
// Skips the LLM – runs the tag→product query directly with caller-supplied tags.
// Response: { tags, query, products }
// ---------------------------------------------------------------------------
app.post("/api/search/refine", async (req, res) => {
  try {
    const { tags, excludeTags = {} } = req.body ?? {};
    if (!tags || Object.keys(tags).length === 0) {
      return res.status(400).json({ error: "tags are required" });
    }
    const { products, query } = await fetchScoredProducts(tags, excludeTags);
    res.json({ tags, query, products });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /api/suggest
// Body: { "cart": [product objects] }
// Uses weighted cosine similarity + MMR diversity to find products similar to
// cart items. Results strictly belong to the same categories as cart items.
// Response: { suggestions: [product objects] }
// ---------------------------------------------------------------------------
app.post("/api/suggest", async (req, res) => {
  try {
    const { cart } = req.body ?? {};
    if (!cart || cart.length === 0) return res.json({ suggestions: [] });

    // Collect all categories present in the cart (strict same-category rule)
    const cartCategories = [...new Set(
      cart.map(p => resolveField(p, "category_id")).filter(Boolean)
    )];
    if (cartCategories.length === 0) return res.json({ suggestions: [] });

    const cartIds = new Set(cart.map(p => String(p._id)));

    // Fetch only products in the same categories, excluding cart items
    const candidates = await db.collection(COLLECTION)
      .find({ category_id: { $in: cartCategories } })
      .toArray();

    const filtered = candidates.filter(p => !cartIds.has(String(p._id)));
    if (filtered.length === 0) return res.json({ suggestions: [] });

    // Build vocabulary from the full pool (cart + candidates) for stable indexing
    const vocab = buildVocabulary([...cart, ...filtered]);

    // Compute centroid of cart vectors
    const cartVectors = cart.map(p => productToVector(p, vocab));
    const dim = cartVectors[0].length;
    const centroid = new Array(dim).fill(0);
    for (const v of cartVectors) v.forEach((val, i) => { centroid[i] += val; });
    centroid.forEach((_, i) => { centroid[i] /= cartVectors.length; });

    // Score candidates by cosine similarity to the cart centroid
    const scored = filtered.map(product => {
      const vec = productToVector(product, vocab);
      return { product, vec, sim: cosineSimilarity(vec, centroid) };
    });
    scored.sort((a, b) => b.sim - a.sim);

    // Select top-20 with MMR diversity (lambda=0.7: 70% relevance, 30% diversity)
    const suggestions = selectWithDiversity(scored, 20, 0.7).map(s => s.product);
    res.json({ suggestions });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Global error handler – last-resort safety net for any unhandled throw
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: err.message || "Internal server error" });
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
connectDB()
  .then(() => {
    app.listen(PORT, () =>
      console.log(`Server listening on http://localhost:${PORT}`)
    );
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });
