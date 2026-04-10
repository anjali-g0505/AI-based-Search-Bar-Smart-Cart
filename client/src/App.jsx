import { useState } from "react";
import { computeNegativeTags, applyNegativeTags } from "./tagFilter";

const CART_ICON = "https://cdn-icons-png.flaticon.com/512/8865/8865579.png";
const AI_ICON = "/Ai icon.png";

export default function App() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState(null);
  const [cart, setCart] = useState([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [dismissed, setDismissed] = useState(new Set());
  const [dismissedProducts, setDismissedProducts] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState("");
  const [dismissedSuggestions, setDismissedSuggestions] = useState(new Set());
  const [activeView, setActiveView] = useState("search"); // "search" | "suggestions"

  function addToCart(product) {
    if (!cart.find((p) => p._id === product._id)) {
      setCart((prev) => [...prev, product]);
    }
  }

  function removeFromCart(productId) {
    setCart((prev) => prev.filter((p) => p._id !== productId));
  }

  function dismissCard(product) {
    setDismissed((prev) => new Set([...prev, product._id]));
    setDismissedProducts((prev) => [...prev, product]);
  }

  async function handleSearch(e) {
    e.preventDefault();
    if (!prompt.trim()) return;

    setLoading(true);
    setError("");
    setResults(null);
    setDismissed(new Set());
    setDismissedProducts([]);
    setSuggestions([]);
    setActiveView("search");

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

  async function handleSuggest() {
    if (cart.length === 0) return;
    setSuggestLoading(true);
    setSuggestError("");
    setSuggestions([]);
    setDismissedSuggestions(new Set());
    try {
      const res = await fetch("/api/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cart }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Server error");
      setSuggestions(data.suggestions || []);
      setActiveView("suggestions");
    } catch (err) {
      setSuggestError(err.message);
      setActiveView("suggestions");
    } finally {
      setSuggestLoading(false);
    }
  }

  async function handleRefine() {
    const refinedTags = applyNegativeTags(results.tags, negativeTags);
    if (Object.keys(refinedTags).length === 0) return;

    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/search/refine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: refinedTags, excludeTags: negativeTags }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Server error");
      setResults(data);
      setDismissed(new Set());
      setDismissedProducts([]);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  const negativeTags = results ? computeNegativeTags(dismissedProducts, results.tags) : {};
  const hasNegativeTags = Object.keys(negativeTags).length > 0;
  const negativeTagPreview = Object.values(negativeTags).flat().join(", ");

  const visibleProducts = results?.products.filter((p) => !dismissed.has(p._id)) || [];

  return (
    <div className="app">
      {/* Cart overlay */}
      {cartOpen && <div className="cart-overlay" onClick={() => setCartOpen(false)} />}

      {/* Cart drawer */}
      <div className={`cart-drawer ${cartOpen ? "open" : ""}`}>
        <div className="cart-drawer-header">
          <h2>Your Cart ({cart.length})</h2>
          <button className="close-drawer" onClick={() => setCartOpen(false)}>✕</button>
        </div>
        {cart.length === 0 ? (
          <p className="cart-empty">Your cart is empty.</p>
        ) : (
          <ul className="cart-list">
            {cart.map((p) => {
              const name = p.name || p.title || p.source?.source_primary_object || "Product";
              const image = p.media?.image_url || p.image || p.imageUrl || p.image_url || null;
              const price = p.price != null ? `₹${p.price}` : p.attributes?.price_tier || null;
              return (
                <li key={p._id} className="cart-item">
                  {image && <img src={image} alt={name} className="cart-item-img" />}
                  <div className="cart-item-info">
                    <span className="cart-item-name">{name}</span>
                    {price && <span className="cart-item-price">{price}</span>}
                  </div>
                  <button className="cart-item-remove" onClick={() => removeFromCart(p._id)}>✕</button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <header>
        <div className="header-row">
          <div>
            <h1>Smart Cart</h1>
            <p>Describe what you're looking for and we'll find it</p>
          </div>
          <button className="cart-btn" onClick={() => setCartOpen(true)} title="View cart">
            <img src={CART_ICON} alt="Cart" className="cart-icon" />
            {cart.length > 0 && <span className="cart-badge">{cart.length}</span>}
          </button>
        </div>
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

      <div className="suggest-btn-wrap">
        <button
          className="suggest-btn"
          onClick={handleSuggest}
          disabled={suggestLoading || cart.length === 0}
          title={cart.length === 0 ? "Add items to your cart first" : "Find products similar to your cart"}
        >
          <img src={AI_ICON} alt="" className="suggest-icon" />
          {suggestLoading ? "Finding suggestions…" : "Suggest more"}
        </button>
      </div>

      {activeView === "search" && hasNegativeTags && (
        <div className="refine-bar">
          <span className="refine-hint">
            Removing from results: <strong>{negativeTagPreview}</strong>
          </span>
          <button className="refresh-btn" onClick={handleRefine} disabled={loading}>
            ↻ Refresh Results
          </button>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      {activeView === "search" && results && (
        <>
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
            {visibleProducts.length} product{visibleProducts.length !== 1 ? "s" : ""} found
          </p>

          {visibleProducts.length === 0 ? (
            <p className="no-results">No products matched. Try a different description.</p>
          ) : (
            <div className="product-grid">
              {visibleProducts.map((product) => (
                <ProductCard
                  key={product._id}
                  product={product}
                  inCart={!!cart.find((p) => p._id === product._id)}
                  onAddToCart={() => addToCart(product)}
                  onDismiss={() => dismissCard(product)}
                />
              ))}
            </div>
          )}
        </>
      )}

      {activeView === "suggestions" && (
        <>
          {suggestError && <p className="error">{suggestError}</p>}
          {suggestions.length > 0 && (
            <>
              <h2 className="suggest-heading">Suggested for You</h2>
              <p className="suggest-subtext">Based on items in your cart — same category, similar style</p>
              <div className="product-grid">
                {suggestions
                  .filter((p) => !dismissedSuggestions.has(p._id))
                  .map((product) => (
                    <ProductCard
                      key={product._id}
                      product={product}
                      inCart={!!cart.find((p) => p._id === product._id)}
                      onAddToCart={() => addToCart(product)}
                      onDismiss={() => setDismissedSuggestions((prev) => new Set([...prev, product._id]))}
                    />
                  ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function ProductCard({ product, inCart, onAddToCart, onDismiss }) {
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

  const link =
    product.link ||
    product.url ||
    product.product_url ||
    product.source?.url ||
    null;

  return (
    <div className="product-card">
      <div className="product-img-wrap">
        {image ? (
          link ? (
            <a href={link} target="_blank" rel="noreferrer">
              <img src={image} alt={name} className="product-img" />
            </a>
          ) : (
            <img src={image} alt={name} className="product-img" />
          )
        ) : (
          <div className="product-img placeholder">{name[0]}</div>
        )}

        {/* Dismiss button */}
        <button className="dismiss-btn" onClick={onDismiss} title="Remove">✕</button>

        {/* Add to cart button */}
        <button
          className={`add-cart-btn ${inCart ? "in-cart" : ""}`}
          onClick={onAddToCart}
          title={inCart ? "Already in cart" : "Add to cart"}
        >
          <img src={CART_ICON} alt="Add to cart" />
        </button>
      </div>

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
