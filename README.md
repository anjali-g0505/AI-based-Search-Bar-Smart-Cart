# AI-Based Smart Search Bar & Smart Cart

An intelligent e-commerce search and recommendation system that combines natural language understanding (via Groq LLM), vector similarity ranking, and a smart cart with personalized suggestions.

---

## Table of Contents

- [Quick Start](#quick-start)
- [Architecture](#architecture)
- [Features & How They Work](#features--how-they-work)
- [Project Structure](#project-structure)
- [Tech Stack](#tech-stack)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)

---

## Quick Start

### Prerequisites

- **Node.js** (v18+)
- **Python 3** with the `groq` package
- MongoDB Atlas access (already configured in `.env`)

```bash
pip install groq
```

### 1. Install Dependencies

```bash
# Install backend dependencies
cd server
npm install

# Install frontend dependencies
cd ../client
npm install
```

### 2. Run the App

Open **two terminals**:

**Terminal 1 — Backend (port 5000):**
```bash
cd server
npm run dev
```
You should see: `Connected to MongoDB – database: olive_oak`

**Terminal 2 — Frontend (port 3000):**
```bash
cd client
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Production Build

```bash
cd client
npm run build    # Outputs to dist/
npm run preview  # Preview the built app
```

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│              BROWSER  (port 3000)               │
│                                                 │
│  React App (App.jsx)                            │
│  ├── Search input & results grid                │
│  ├── Cart drawer & floating FAB                 │
│  ├── Suggestions tab                            │
│  └── Tag refinement logic (tagFilter.js)        │
└──────────┬──────────────────────────────────────┘
           │  POST /api/search
           │  POST /api/search/refine
           │  POST /api/suggest
           │  (Vite proxy → localhost:5000)
┌──────────▼──────────────────────────────────────┐
│           EXPRESS SERVER  (port 5000)           │
│                                                 │
│  ┌──────────────────────────────────────────┐  │
│  │ REST API endpoints (server/index.js)     │  │
│  │  • /api/search  → spawn Python script   │  │
│  │  • /api/search/refine → tag-based query │  │
│  │  • /api/suggest → cosine similarity     │  │
│  └───────────────┬──────────────────────────┘  │
│                  │  child_process.spawn         │
│  ┌───────────────▼──────────────────────────┐  │
│  │ Python  (prompt_to_tag.py)               │  │
│  │  • Sends prompt + user prefs to Groq     │  │
│  │  • llama-3.3-70b-versatile extracts tags │  │
│  │  • Returns structured JSON tags          │  │
│  └───────────────┬──────────────────────────┘  │
│                  │                              │
│  ┌───────────────▼──────────────────────────┐  │
│  │ MongoDB Atlas (Cloud)                    │  │
│  │  • products          — product catalog   │  │
│  │  • user_preferences  — user profiles     │  │
│  └──────────────────────────────────────────┘  │
└─────────────────────────────────────────────────┘
```

**Request flow:**
1. User types a natural-language query in the frontend.
2. React POSTs to `/api/search` on the Express server.
3. Express spawns `prompt_to_tag.py` as a child process.
4. The Python script calls the Groq LLM, which returns structured JSON tags.
5. Express queries MongoDB using those tags, ranks products by cosine similarity, and returns the top 20.
6. React renders the results and the matched tags.

---

## Features & How They Work

### 1. AI-Powered Natural Language Search

**Files:** [prompt_to_tag.py](prompt_to_tag.py), [server/index.js](server/index.js)

Users can search with plain English — e.g., *"cosy living room on a budget"* — instead of keyword filters.

**How the code works:**
- Express receives the query and calls `python prompt_to_tag.py "<prompt>" '<prefs_json>'` via `child_process.spawn`.
- The Python script builds a system prompt that includes the full product schema (all valid categories, aesthetics, moods, price tiers, etc.) and the user's saved preferences.
- Groq's `llama-3.3-70b-versatile` model (temp 0.3, max 512 tokens) reads the prompt and returns a JSON object mapping schema fields to matched values, e.g.:
  ```json
  {
    "category_id": ["living-room"],
    "attributes.mood_feel": ["Cosy & Inviting"],
    "attributes.price_tier": ["cheap", "medium"]
  }
  ```
- Tags are validated against the known schema — illegal values are discarded.
- Express uses the tags to build a MongoDB `$or` query and fetches matching products.

---

### 2. Content-Based Product Ranking

**File:** [server/index.js](server/index.js) — `productToVector()`, `cosineSimilarity()`, `fetchScoredProducts()`

Raw MongoDB matches are ranked by relevance before being shown to the user.

**How the code works:**
- Each product is converted to a weighted one-hot vector across all schema fields.
- Field weights reflect their importance to user intent:
  | Field | Weight |
  |-------|--------|
  | `category_id` | 3.0 |
  | `attributes.price_tier` | 2.0 |
  | `attributes.materials` | 1.7 |
  | `source.source_primary_object` | 1.7 |
  | `attributes.aesthetic_style` | 1.5 |
  | `attributes.mood_feel` | 1.5 |
  | `attributes.color_palette` | 1.3 |
- A query vector is built from the extracted tags using the same weights.
- Cosine similarity between the query vector and each product vector produces a relevance score.
- Products are sorted by score; the top 20 are returned.

---

### 3. Smart Cart Suggestions

**File:** [server/index.js](server/index.js) — `/api/suggest` endpoint, `selectWithDiversity()`

When a user adds items to the cart, the app automatically suggests complementary products from the same category.

**How the code works:**
- The cart items are sent to `/api/suggest`.
- Only products in the same category as the cart items are considered (strict category rule).
- A **centroid vector** is computed by averaging the vectors of all cart items.
- All candidate products are scored by cosine similarity to the centroid.
- **Maximal Marginal Relevance (MMR)** with λ=0.7 picks the final 20 suggestions — balancing 70% relevance to the cart centroid against 30% diversity among the selected results. This prevents surfacing 20 nearly-identical items.

---

### 4. Dismissal-Based Refinement

**Files:** [client/src/tagFilter.js](client/src/tagFilter.js), [server/index.js](server/index.js)

Users can dismiss products they dislike. The system detects patterns in dismissed items and automatically filters them out of future results.

**How the code works:**
- When a user dismisses a product, it's added to a `dismissed` list in React state.
- `computeNegativeTags(dismissed, activeTags)` in `tagFilter.js` counts how often each attribute value appears across dismissed items. Any value appearing in ≥70% of dismissed products is marked as a *negative tag*.
- `applyNegativeTags()` removes negative tags from the active tag set so they won't match future queries.
- On "Refine", React POSTs to `/api/search/refine` with both the remaining `tags` (positive) and `excludeTags` (negative).
- The server builds a MongoDB query using `$and [ { $or: positiveTags }, { field: { $nin: negativeValues } } ]`.

**Example:** User dismisses three "Modern" sofas → "Modern" flagged as negative → next search hides all Modern products.

---

### 5. User Preferences Personalisation

**File:** [prompt_to_tag.py](prompt_to_tag.py) — `_build_pref_context()`

Each search is enriched by the user's saved aesthetic and budget preferences stored in MongoDB.

**How the code works:**
- On startup, the server fetches the user's preferences document from the `user_preferences` collection (keyed by `user_id`).
- Preferences (`aesthetic_style`, `budget_tier`, `mood_feel`) are passed as a JSON argument to `prompt_to_tag.py`.
- `_build_pref_context()` maps these preferences to the product schema field names and appends a preference block to the LLM system prompt.
- The LLM incorporates the preferences when it doesn't find an explicit override in the user's query (e.g., a query that explicitly mentions "cheap" overrides a saved `budget_tier: "premium"`).

---

### 6. Product Display & Shopping Cart UI

**Files:** [client/src/App.jsx](client/src/App.jsx), [client/src/App.css](client/src/App.css)

**How the code works:**
- `App.jsx` manages all state: `results`, `cart`, `dismissed`, `suggestions`, `activeTags`, `negativeTags`.
- The product grid uses CSS Grid with responsive breakpoints (4 cols → 3 → 2 → 1).
- Each `ProductCard` shows image, name, category, price tier, style, and mood, plus **Dismiss** and **Add to Cart** buttons.
- The cart is a fixed right-side drawer that slides in/out. Items can be removed individually.
- A floating action button (FAB) at the bottom-right shows the cart count and triggers the drawer.
- A **Tags bar** below the search box shows which tags the current query matched.
- A **Refine hint bar** appears automatically when negative tags have been computed, offering a one-click refine button.
- The **Suggestions tab** renders cart-based recommendations in the same product grid layout.
- Styling uses glassmorphism (backdrop-filter blur), subtle animations, and a warm neutral palette.

---

## Project Structure

```
AI-based-Search-Bar-Smart-Cart/
│
├── client/                     # React + Vite frontend
│   ├── src/
│   │   ├── App.jsx             # Main component: search, cart, suggestions, state
│   │   ├── App.css             # All styling (glassmorphism, grid, animations)
│   │   ├── tagFilter.js        # Negative-tag refinement logic (client-side)
│   │   └── main.jsx            # React entry point
│   ├── public/
│   │   └── Ai icon.png         # Header icon
│   ├── index.html
│   ├── vite.config.js          # Dev server + /api proxy to port 5000
│   └── package.json
│
├── server/
│   ├── index.js                # Express server, all API endpoints, ranking logic
│   ├── package.json
│   └── .env                    # MONGO_URI, GROQ_API_KEY, PORT
│
├── prompt_to_tag.py            # Python: Groq LLM tag extraction
├── .env                        # Root-level GROQ_API_KEY
└── .gitignore
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, Vite 5 |
| Backend | Node.js, Express 4 |
| Database | MongoDB (Atlas cloud) |
| AI / NLP | Groq API — `llama-3.3-70b-versatile` |
| LLM client | Python `groq` SDK |
| IPC | Node.js `child_process.spawn` |
| Dev tooling | Nodemon, Vite HMR |

---

## Environment Variables

**`server/.env`**
```
MONGO_URI=<your MongoDB Atlas connection string>
GROQ_API_KEY=<your Groq API key>
PORT=5000
```

**`.env` (root)**
```
GROQ_API_KEY=<your Groq API key>
```

---

## API Reference

### `POST /api/search`
Runs the full AI search pipeline.

**Body:**
```json
{ "prompt": "cosy living room on a budget" }
```

**Response:**
```json
{
  "results": [ /* top 20 ranked products */ ],
  "tags": { "category_id": ["living-room"], "attributes.price_tier": ["cheap"] }
}
```

---

### `POST /api/search/refine`
Direct tag-based search with explicit exclusions (no LLM call).

**Body:**
```json
{
  "tags": { "category_id": ["living-room"] },
  "excludeTags": { "attributes.aesthetic_style": ["Modern"] }
}
```

**Response:** Same shape as `/api/search`.

---

### `POST /api/suggest`
Returns cart-based product suggestions using cosine similarity + MMR diversity.

**Body:**
```json
{ "cart": [ /* array of product objects */ ] }
```

**Response:**
```json
{ "suggestions": [ /* top 20 diverse suggestions */ ] }
```
