import { useState } from "react";

export default function App() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState(null);

  async function handleSearch(e) {
    e.preventDefault();
    if (!prompt.trim()) return;

    setLoading(true);
    setError("");
    setResults(null);

    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Server error");
      setResults(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="app">
      <header>
        <h1>Smart Cart</h1>
        <p>Describe what you're looking for and we'll find it</p>
      </header>

      <form onSubmit={handleSearch} className="search-form">
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g. cosy living room decor on a budget..."
          className="search-input"
          disabled={loading}
        />
        <button type="submit" className="search-btn" disabled={loading || !prompt.trim()}>
          {loading ? "Searching…" : "Search"}
        </button>
      </form>

      {error && <p className="error">{error}</p>}

      {results && (
        <>
          {/* Active filters */}
          <div className="tags-bar">
            {Object.entries(results.tags).map(([field, values]) => (
              <span key={field} className="tag-group">
                <span className="tag-label">{field.split(".").pop()}:</span>
                {values.map((v) => (
                  <span key={v} className="tag-chip">{v}</span>
                ))}
              </span>
            ))}
          </div>

          <p className="result-count">
            {results.products.length} product{results.products.length !== 1 ? "s" : ""} found
          </p>

          {results.products.length === 0 ? (
            <p className="no-results">No products matched. Try a different description.</p>
          ) : (
            <div className="product-grid">
              {results.products.map((product) => (
                <ProductCard key={product._id} product={product} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ProductCard({ product }) {
  const name =
    product.name ||
    product.title ||
    product["source.source_primary_object"] ||
    product.source?.source_primary_object ||
    "Product";

  const image =
    product.media?.image_url ||
    product.image ||
    product.imageUrl ||
    product.image_url ||
    null;

  const price =
    product.price != null
      ? `₹${product.price}`
      : product.attributes?.price_tier
      ? product.attributes.price_tier
      : null;

  const category = product.category_id || product.category || null;

  return (
    <div className="product-card">
      {image ? (
        <img src={image} alt={name} className="product-img" />
      ) : (
        <div className="product-img placeholder">{name[0]}</div>
      )}
      <div className="product-info">
        <h3 className="product-name">{name}</h3>
        {category && <span className="product-category">{category}</span>}
        {price && <span className="product-price">{price}</span>}
        {product.attributes?.aesthetic_style && (
          <span className="product-style">{product.attributes.aesthetic_style}</span>
        )}
        {product.attributes?.mood_feel && (
          <span className="product-mood">{product.attributes.mood_feel}</span>
        )}
      </div>
    </div>
  );
}
