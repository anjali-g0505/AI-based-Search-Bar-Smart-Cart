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
function extractTagsFromPython(prompt, preferences) {
  return new Promise((resolve, reject) => {
    const args = [PYTHON_SCRIPT, prompt];
    if (preferences) args.push(JSON.stringify(preferences));

    const py = spawn("python", args);

    let stdout = "";
    let stderr = "";

    py.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    py.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

    py.on("close", (code) => {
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

async function fetchScoredProducts(tags) {
  const orConditions = Object.entries(tags).map(([field, values]) => ({
    [field]: { $in: values },
  }));
  const query = { $or: orConditions };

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
  const { prompt } = req.body;
  if (!prompt || !prompt.trim()) {
    return res.status(400).json({ error: "prompt is required" });
  }
  try {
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
  const { tags } = req.body;
  if (!tags || Object.keys(tags).length === 0) {
    return res.status(400).json({ error: "tags are required" });
  }
  try {
    const { products, query } = await fetchScoredProducts(tags);
    res.json({ tags, query, products });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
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
