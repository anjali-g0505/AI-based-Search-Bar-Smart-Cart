/**
 * tagFilter.js
 * ------------
 * Algorithm for refining search tags based on products the user has dismissed.
 *
 * Approach
 * --------
 * 1. For each dismissed product, determine which of the active search tags it
 *    actually matched (its "matched tags").
 * 2. Find the INTERSECTION of matched tags across ALL dismissed products.
 *    Only tags that every single dismissed product shares are considered
 *    "negative" — these are the things the user clearly doesn't want.
 * 3. Strip those negative tag values from the active search tags and return
 *    the refined set to be used in a fresh query.
 */

/**
 * Resolves a field against a product object.
 * Tries two strategies so it works regardless of how MongoDB stored the document:
 *   1. Flat key  – product["source.source_primary_object"]  (literal dot in key name)
 *   2. Nested    – product.source.source_primary_object     (real nested object)
 *
 * @param {object} product
 * @param {string} field   dot-separated path
 * @returns {string|string[]|undefined}
 */
function resolveField(product, field) {
  // Strategy 1: literal flat key (e.g. MongoDB doc stored with dots in field name)
  if (Object.prototype.hasOwnProperty.call(product, field)) {
    return product[field];
  }
  // Strategy 2: traverse nested path
  return field.split(".").reduce((obj, key) => obj?.[key], product);
}

/**
 * Given a single product and the full set of active search tags, returns only
 * the tag values that this product actually possesses.
 *
 * @param {object} product
 * @param {object} searchTags  e.g. { "category_id": ["decor","bedroom"], ... }
 * @returns {object}           subset of searchTags matched by this product
 */
export function getProductMatchedTags(product, searchTags) {
  const matched = {};

  for (const [field, values] of Object.entries(searchTags)) {
    const productValue = resolveField(product, field);
    if (productValue === undefined || productValue === null) continue;

    const matchingValues = values.filter((v) =>
      Array.isArray(productValue) ? productValue.includes(v) : productValue === v
    );

    if (matchingValues.length > 0) {
      matched[field] = matchingValues;
    }
  }

  return matched;
}

/**
 * Computes negative tags using a frequency threshold.
 * A tag value is considered "negative" if it appears in at least
 * `threshold` (default 70%) of the dismissed products.
 *
 * @param {object[]} dismissedProducts  array of full product objects
 * @param {object}   searchTags         the current active search tags
 * @param {number}   threshold          fraction of dismissed products (0–1)
 * @returns {object}                    tags to avoid in future queries
 */
export function computeNegativeTags(dismissedProducts, searchTags, threshold = 0.7) {
  if (dismissedProducts.length === 0) return {};

  const total = dismissedProducts.length;

  // Build a matched-tag map for each dismissed product
  const allMatched = dismissedProducts.map((p) =>
    getProductMatchedTags(p, searchTags)
  );

  // Gather every field that appears in any dismissed product's matched tags
  const allFields = new Set(allMatched.flatMap((m) => Object.keys(m)));

  const negative = {};

  for (const field of allFields) {
    // All unique tag values seen for this field across dismissed products
    const allValues = new Set(allMatched.flatMap((m) => m[field] || []));

    const negativeValues = [];
    for (const value of allValues) {
      const count = allMatched.filter((m) => m[field]?.includes(value)).length;
      if (count / total >= threshold) {
        negativeValues.push(value);
      }
    }

    if (negativeValues.length > 0) {
      negative[field] = negativeValues;
    }
  }

  return negative;
}

/**
 * Returns a new search-tags object with all negative tag values removed.
 * Fields that become empty after removal are dropped entirely.
 *
 * @param {object} searchTags   current active tags
 * @param {object} negativeTags tags to remove (output of computeNegativeTags)
 * @returns {object}            refined tags safe to use in a new query
 */
export function applyNegativeTags(searchTags, negativeTags) {
  const refined = {};

  for (const [field, values] of Object.entries(searchTags)) {
    const bad = new Set(negativeTags[field] || []);
    const good = values.filter((v) => !bad.has(v));
    if (good.length > 0) {
      refined[field] = good;
    }
  }

  return refined;
}
